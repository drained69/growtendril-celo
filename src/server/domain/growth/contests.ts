import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { DB } from "@/server/db/client";
import * as s from "@/server/db/schema";
import { audit } from "@/server/db/helpers";
import { sha256 } from "@/server/lib/ids";
import { COPY_SIMILARITY, CONTEST_FINAL_MS, CONTEST_GRACE_MS, CONTEST_JUDGE_LIMIT_MS, CONTEST_LIMITS, CONTEST_READINGS, FLAG_LABEL, duelPairs, finalists, hasKeyword, headToHead, middleReading, rankEntries, readingTotal, resultsHash, similarity, talksToJudge, wordsToJudge, type Duel, type Judgement, type RankInput } from "@/lib/contests";
import { SPOT_TAKING, type ProofKind } from "@/lib/open-campaigns";
import { recordDecision, writeReceipt } from "@/server/domain/agent/decisions";
import type { Compare, Judge } from "@/server/domain/growth/contest-judge";
import { openByProgram, reviewEndsAt, takenSpots } from "@/server/domain/growth/open-campaigns";
import { tellContestOwner, tellParticipant } from "@/server/domain/growth/open-emails";
import type { ProofReader } from "@/server/domain/growth/open-proof";

type Campaign = typeof s.openCampaigns.$inferSelect;
type Claim = typeof s.openClaims.$inferSelect;
export interface Entry { claim: Claim; code: string; trackedPath: string }

const RECHECK_TRIES = 5;
const JUDGE_TRIES = 6;
const blank = (): Judgement => ({ readings: [] });
const allowed = (j: Judgement, what: NonNullable<Judgement["cleared"]>[number]) => !!j.cleared?.includes(what);
export const closedAt = (c: Campaign) => c.entriesClosedAt ?? c.endsAt ?? c.updatedAt;

/** Entries oldest first, so a copy is always the later one. */
export async function contestEntries(db: DB, openCampaignId: string): Promise<Entry[]> {
  const rows = await db.select({ claim: s.openClaims, code: s.openParticipants.code, link: s.campaigns.referralCode }).from(s.openClaims)
    .innerJoin(s.openParticipants, eq(s.openParticipants.id, s.openClaims.participantId))
    .innerJoin(s.campaigns, eq(s.campaigns.id, s.openParticipants.campaignId))
    .where(eq(s.openClaims.openCampaignId, openCampaignId)).orderBy(asc(s.openClaims.createdAt), asc(s.openClaims.id));
  return rows.map(({ claim, code, link }) => ({ claim, code, trackedPath: `/r/${link}` }));
}

/** Writes only if nobody else changed the entry since it was read. */
async function save(db: DB, claim: Claim, set: Partial<Claim>, now: Date): Promise<Claim | null> {
  const [row] = await db.update(s.openClaims).set({ ...set, updatedAt: now })
    .where(and(eq(s.openClaims.id, claim.id), eq(s.openClaims.status, claim.status), sql`${s.openClaims.judgement} is not distinct from ${claim.judgement ? sql`${JSON.stringify(claim.judgement)}::jsonb` : sql`null::jsonb`}`)).returning();
  return row ?? null;
}
const setAside = (db: DB, claim: Claim, judgement: Judgement, flag: NonNullable<Judgement["flag"]>, now: Date) =>
  save(db, claim, { status: "needs_owner", judgement: { ...judgement, flag }, checks: [...claim.checks.filter((c) => c.key !== "judge"), { key: "judge", result: "unsure", detail: FLAG_LABEL[flag] }] }, now);

/**
 * Opens the post again once entries are closed, so nobody can enter one post and win with another.
 * Returns the entry ready to be judged, or null when it was set aside, left out or must wait.
 */
export async function recheckEntry(db: DB, c: Campaign, entry: Entry, earlier: Entry[], read: ProofReader, now: Date): Promise<Entry | null> {
  const { claim } = entry, judgement = claim.judgement ?? blank();
  let text = claim.proofText ?? "";
  const result = await read(claim.proofUrl, c.proofKind as ProofKind);
  const certain = result.ok && result.exact;
  if (result.ok) {
    const body = (result.body ?? result.text).slice(0, CONTEST_LIMITS.maxTextChars);
    const seen = certain ? result.body ?? result.text : result.text;
    const missing = [
      ...(seen.toLowerCase().includes(entry.code.toLowerCase()) || seen.toLowerCase().includes(entry.trackedPath.toLowerCase()) ? [] : [entry.code]),
      ...c.keywords.filter((k) => !hasKeyword(seen, k)),
    ];
    // A business that already looked at this entry and let it compete has the final word.
    if (missing.length && certain && !allowed(judgement, "checks")) {
      await save(db, claim, { status: "not_selected", rejectReason: `When entries closed, the post no longer showed ${missing.join(", ")}`, decidedBy: "auto", decidedAt: now }, now);
      return null;
    }
    // Not certain, so a person looks: a page can hide text from us, but it can also have lost its code.
    if (missing.length && !allowed(judgement, "checks") && !allowed(judgement, "changed")) { await setAside(db, claim, judgement, "changed", now); return null; }
    text = body;
  } else if (!allowed(judgement, "unreadable")) {
    const tries = (judgement.recheckTries ?? 0) + 1;
    if (tries >= RECHECK_TRIES) await setAside(db, claim, { ...judgement, recheckTries: tries }, "unreadable", now);
    else await save(db, claim, { judgement: { ...judgement, recheckTries: tries } }, now);
    return null;
  }
  const next: Judgement = { ...judgement, recheckedAt: now.toISOString() };
  const words = wordsToJudge(text, entry.code);
  const copy = !allowed(judgement, "copy") && earlier.some((e) => e.claim.status !== "rejected" && e.claim.proofText && similarity(wordsToJudge(e.claim.proofText, e.code), words) >= COPY_SIMILARITY);
  if (copy) { await setAside(db, claim, judgement, "copy", now); return null; }
  if (!allowed(judgement, "talks_to_judge") && talksToJudge(words)) { await setAside(db, claim, judgement, "talks_to_judge", now); return null; }
  const saved = await save(db, claim, { judgement: next, proofText: text, ...(result.ok ? { proofTextHash: sha256(result.text) } : {}) }, now);
  return saved ? { ...entry, claim: saved } : null;
}

/** One more reading of one entry. Returns false when the judge itself isn't available. */
export async function readEntry(db: DB, c: Campaign, entry: Entry, judge: Judge, now: Date): Promise<{ entry: Entry | null; available: boolean }> {
  const { claim } = entry, judgement = claim.judgement ?? blank();
  const r = await judge({ task: c.task, criteria: c.criteria ?? "", keywords: c.keywords, code: entry.code, text: claim.proofText ?? "" });
  if (!r.ok) {
    if (r.unavailable) return { entry: null, available: false };
    const failures = (judgement.failures ?? 0) + 1;
    if (failures >= JUDGE_TRIES) { await setAside(db, claim, { ...judgement, failures }, "unscored", now); return { entry: null, available: true }; }
    const saved = await save(db, claim, { judgement: { ...judgement, failures } }, now);
    return { entry: saved ? { ...entry, claim: saved } : null, available: true };
  }
  if (r.talksToJudge && !allowed(judgement, "talks_to_judge")) { await setAside(db, claim, judgement, "talks_to_judge", now); return { entry: null, available: true }; }
  const readings = [...judgement.readings, r.reading], middle = middleReading(readings)!;
  const done = readings.length >= CONTEST_READINGS;
  const saved = await save(db, claim, { judgement: { ...judgement, readings, model: r.model }, ...(done ? { score: readingTotal(middle), judgedAt: now } : {}) }, now);
  return { entry: saved ? { ...entry, claim: saved } : null, available: true };
}

const judged = (e: Entry) => (e.claim.judgement?.readings.length ?? 0) >= CONTEST_READINGS;

const rankInput = (e: Entry): RankInput => {
  const middle = middleReading(e.claim.judgement?.readings ?? []);
  return { id: e.claim.id, score: middle ? readingTotal(middle) : 0, brief: middle?.brief ?? 0, submittedAt: e.claim.createdAt };
};
const DUEL_TRIES = 4;
const settled = (d: Duel) => d.votes.length >= 2;

/**
 * The next close call to settle, if any: one comparison, saved right away. Returns "done" when every
 * pair of finalists has been compared in both orders, or "down" when the judge isn't available.
 */
export async function nextDuel(db: DB, c: Campaign, winners: number, entries: readonly Entry[], compare: Compare, now: Date): Promise<"done" | "more" | "down"> {
  const competing = entries.filter((e) => e.claim.status === "entered" && judged(e));
  const close = finalists(competing.map(rankInput), winners, c.minScore ?? 0);
  const [fresh] = await db.select({ duels: s.openCampaigns.duels, resultsAt: s.openCampaigns.resultsAt }).from(s.openCampaigns).where(eq(s.openCampaigns.id, c.id));
  if (!fresh || fresh.resultsAt) return "done";
  for (const [a, b] of duelPairs(close)) {
    const duel: Duel = fresh.duels.find((d) => d.a === a && d.b === b) ?? { a, b, votes: [] };
    if (settled(duel)) continue;
    const [ea, eb] = [a, b].map((id) => competing.find((e) => e.claim.id === id)!).map((e) => ({ text: e.claim.proofText ?? "", code: e.code }));
    // First vote shows a then b; the second swaps them.
    const swapped = duel.votes.length === 1;
    const r = await compare({ task: c.task, criteria: c.criteria ?? "", keywords: c.keywords }, swapped ? eb : ea, swapped ? ea : eb);
    if (!r.ok && r.unavailable) return "down";
    const failures = (duel.failures ?? 0) + (r.ok ? 0 : 1);
    const vote = r.ok ? (r.better === "tie" ? "tie" : (r.better === "first") !== swapped ? "a" : "b") : failures >= DUEL_TRIES ? "tie" : null;
    const next: Duel = { ...duel, votes: vote ? [...duel.votes, vote] : duel.votes, ...(failures ? { failures } : {}) };
    const duels = [...fresh.duels.filter((d) => !(d.a === a && d.b === b)), next];
    await db.update(s.openCampaigns).set({ duels, updatedAt: now }).where(and(eq(s.openCampaigns.id, c.id), sql`${s.openCampaigns.duels} = ${JSON.stringify(fresh.duels)}::jsonb`, sql`${s.openCampaigns.resultsAt} is null`));
    return "more";
  }
  return "done";
}

/** When an undecided entry is left out: a day after closing or after it was set aside, whichever is later. */
export const decideBy = (c: Campaign, claim: Claim) => new Date(Math.min(Math.max(closedAt(c).getTime(), claim.updatedAt.getTime()) + CONTEST_GRACE_MS, closedAt(c).getTime() + CONTEST_FINAL_MS));

export type ContestState = "judging" | "waiting_owner" | "ready" | "owner_picks";
/** What still stands between closing entries and the results. */
export function contestState(c: Campaign, entries: readonly Entry[], now: Date): ContestState {
  const since = now.getTime() - closedAt(c).getTime();
  const unscored = entries.some((e) => e.claim.status === "entered" && !judged(e));
  if (unscored) return since >= CONTEST_JUDGE_LIMIT_MS ? "owner_picks" : "judging";
  // Each doubtful entry gets its own full day, counted from closing or from when it was set aside.
  const open = entries.filter((e) => ["checking", "needs_owner"].includes(e.claim.status));
  const waiting = open.some((e) => now.getTime() < decideBy(c, e.claim).getTime());
  return waiting ? "waiting_owner" : "ready";
}

/**
 * Makes the ranking final, once. Winners go straight to being set aside on Celo, or wait for the
 * business when automatic approval is off or GrowTendril can't approve in this campaign.
 */
export async function finishContest(db: DB, openCampaignId: string, now: Date, opts: { ownerPicks?: boolean; asIs?: boolean } = {}) {
  const done = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`open:${openCampaignId}`}))`);
    const work = tx as unknown as DB;
    const [c] = await work.select().from(s.openCampaigns).where(eq(s.openCampaigns.id, openCampaignId));
    if (!c || c.kind !== "contest" || c.status !== "ended" || c.resultsAt) return null;
    const [program] = await work.select().from(s.creatorPrograms).where(eq(s.creatorPrograms.id, c.programId));
    const entries = await contestEntries(work, c.id);
    const competing = entries.filter((e) => e.claim.status === "entered" && (judged(e) || opts.ownerPicks));
    const ranked = rankEntries(competing.map(rankInput), program.slots, c.minScore ?? 0, c.duels);
    // Never final while a close call is open, unless the business is choosing or the judge ran out of time.
    if (!opts.ownerPicks && !opts.asIs && duelPairs(finalists(competing.map(rankInput), program.slots, c.minScore ?? 0)).some(([a, b]) => !c.duels.some((d) => d.a === a && d.b === b && settled(d)))) return null;
    for (const e of entries.filter((x) => ["checking", "needs_owner"].includes(x.claim.status)))
      await work.update(s.openClaims).set({ status: "not_selected", rejectReason: "This entry couldn't be confirmed in time", decidedBy: "auto", decidedAt: now, updatedAt: now }).where(eq(s.openClaims.id, e.claim.id));
    const byId = new Map(competing.map((e) => [e.claim.id, e.claim]));
    const hash = resultsHash(ranked.map((r) => ({ id: r.id, rank: r.rank, score: r.score, textHash: byId.get(r.id)!.proofTextHash })));
    const auto = c.autoApprove && !!c.agentAddress && !opts.ownerPicks;
    const winners: string[] = [], others: string[] = [];
    for (const r of ranked) {
      const status = opts.ownerPicks ? "needs_owner" : r.wins ? (auto ? "approved_waiting" : "needs_owner") : "not_selected";
      await work.update(s.openClaims).set({ status, ...(opts.ownerPicks ? {} : { rank: r.rank, score: r.score }), ...(r.wins && auto ? { decidedBy: "contest", decidedAt: now } : {}), updatedAt: now }).where(eq(s.openClaims.id, r.id));
      (status === "not_selected" ? others : winners).push(r.id);
    }
    await work.update(s.openCampaigns).set({ resultsAt: now, resultsHash: hash, updatedAt: now }).where(eq(s.openCampaigns.id, c.id));
    await audit(work, { projectId: c.projectId, actorType: "agent", action: opts.ownerPicks ? "open_campaign.owner_picks" : "open_campaign.results", target: c.id, data: { resultsHash: hash, entries: ranked.length, winners: ranked.filter((r) => r.wins).map((r) => ({ claim: r.id, rank: r.rank, score: r.score })), auto } });
    return { campaign: c, program, ranked, hash, winners, others, auto };
  });
  if (!done) return null;
  const { campaign, ranked, hash, others, auto } = done;
  const left = (await contestEntries(db, campaign.id)).filter((e) => e.claim.status === "not_selected").map((e) => e.claim.id);
  // The receipt is the record of how winners were chosen; workspaces with a Payout account save it on Celo.
  await recordDecision(db, {
    projectId: campaign.projectId, agent: "judge", kind: "contest_results", status: "executed", dataMode: "LIVE",
    action: { action: "contest_results", contest: campaign.slug, resultsHash: hash, winners: done.program.slots },
    rationale: opts.ownerPicks ? `The AI judge couldn't finish "${campaign.title}" in time, so the business picks the winners.` : `Ranked ${ranked.length} ${ranked.length === 1 ? "entry" : "entries"} in "${campaign.title}" by score. ${ranked.filter((r) => r.wins).length} won.`,
    inputs: { reasons: ranked.slice(0, 20).map((r) => `#${r.rank}: ${r.score}/100${r.preferred !== undefined ? `, preferred ${r.preferred} times head to head` : ""}${r.wins ? " (wins)" : ""}`) },
  }).then((d) => writeReceipt(db, d.id)).catch((e) => console.warn(`[contests] receipt failed: ${(e as Error).message}`));
  for (const id of new Set([...others, ...left])) await tellParticipant(db, id, "not_selected");
  await tellContestOwner(db, campaign.id, opts.ownerPicks ? "pick" : auto ? "results" : "confirm");
  return done;
}

/** The host gives a freed prize to the next entry in line. Nobody can be skipped. */
export async function passPrizeOn(db: DB, projectId: string, userId: string, programId: string, now = new Date()) {
  const { campaign, program } = await openByProgram(db, projectId, programId);
  if (campaign.kind !== "contest" || !campaign.resultsAt) throw new Error("This contest has no results yet");
  if (!campaign.endsAt || reviewEndsAt(campaign.endsAt) <= now) throw new Error("Prizes in this contest can no longer be given");
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`open:${campaign.id}`}))`);
    const work = tx as unknown as DB;
    const waiting = await work.select({ id: s.openClaims.id }).from(s.openClaims).where(and(eq(s.openClaims.openCampaignId, campaign.id), eq(s.openClaims.status, "needs_owner")));
    if (await takenSpots(work, campaign.id) + waiting.length >= program.slots) throw new Error("Every prize already has a winner");
    const next = await nextInLine(work, campaign);
    if (!next) throw new Error("No other entry reached the lowest winning score");
    await work.update(s.openClaims).set({ status: "approved_waiting", decidedBy: userId, decidedAt: now, updatedAt: now }).where(eq(s.openClaims.id, next.id));
    await audit(work, { projectId, actorType: "user", actorId: userId, action: "open_campaign.pass_prize", target: next.id, data: { rank: next.rank, score: next.score } });
    return next;
  });
}
/** The best ranked entry that didn't win and reached the lowest winning score. */
export async function nextInLine(db: DB, campaign: Campaign): Promise<Claim | null> {
  const rows = await db.select().from(s.openClaims).where(and(eq(s.openClaims.openCampaignId, campaign.id), eq(s.openClaims.status, "not_selected"))).orderBy(asc(s.openClaims.rank));
  return rows.find((r) => r.rank !== null && (r.score ?? 0) >= (campaign.minScore ?? 0)) ?? null;
}

/** What anyone may see once results are out: place, score, reason and the post itself. */
export async function contestResults(db: DB, campaign: Campaign) {
  if (!campaign.resultsAt) return [];
  const rows = await db.select().from(s.openClaims).where(and(eq(s.openClaims.openCampaignId, campaign.id), sql`${s.openClaims.rank} is not null`)).orderBy(asc(s.openClaims.rank));
  return rows.map((r) => ({ id: r.id, rank: r.rank!, score: r.score ?? 0, url: r.proofUrl, status: r.status, turnedDown: r.status === "rejected", won: (SPOT_TAKING as string[]).includes(r.status) || (r.status === "needs_owner" && r.rank !== null), reading: middleReading(r.judgement?.readings ?? []), duel: headToHead(campaign.duels, r.id), tx: r.payTx ?? r.queueTx }));
}
export const entryCount = async (db: DB, openCampaignId: string) => {
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(s.openClaims).where(and(eq(s.openClaims.openCampaignId, openCampaignId), inArray(s.openClaims.status, ["checking", "needs_owner", "entered", "approved_waiting", "queueing", "approved_queued", "paid", "not_selected", "objected"])));
  return n;
};
