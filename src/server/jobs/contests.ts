import { and, asc, eq, isNull } from "drizzle-orm";
import type { DB } from "@/server/db/client";
import * as s from "@/server/db/schema";
import { CONTEST_JUDGE_LIMIT_MS, CONTEST_READINGS } from "@/lib/contests";
import { contestCompare, contestJudge, type Compare, type Judge } from "@/server/domain/growth/contest-judge";
import { closedAt, contestEntries, contestState, finishContest, nextDuel, readEntry, recheckEntry, type Entry } from "@/server/domain/growth/contests";
import { proofReader, type ProofReader } from "@/server/domain/growth/open-proof";

export interface ContestDeps { judge: Judge; compare: Compare; read: ProofReader; afterResults?: (db: DB, projectId: string) => Promise<unknown>; clock?: () => number }
/** Saves the results receipt on Celo for workspaces that have a Payout account. */
async function saveOnCelo(db: DB, projectId: string) {
  const { syncWorkspaceToChain } = await import("@/server/integrations/celo/protocol");
  await syncWorkspaceToChain(db, projectId);
}
export const liveContestDeps = (): ContestDeps => ({ judge: contestJudge(), compare: contestCompare(), read: proofReader(), afterResults: saveOnCelo });

/** A tick stops starting new work after this long; the next one continues where it stopped. */
const TICK_MS = 50_000;
/** Entries judged side by side. */
const PARALLEL = 3;
let running = false;

/** Starts a tick without making anyone wait for it. A tick already running is left alone. */
export function startContestTick(db: DB, deps?: ContestDeps) {
  void contestTick(db, deps).then((r) => { if (r.errors.length) console.warn(`[contests] ${r.errors.slice(0, 5).join(" | ")}`); }, (e: Error) => console.warn(`[contests] ${e.message}`));
}

/**
 * Runs every minute. Once a contest's entries close: opens each post again, has it scored three
 * times, then ranks everything and names the winners. Every step is saved, so a restart continues
 * where it stopped, and the results can be made final only once.
 */
export async function contestTick(db: DB, deps: ContestDeps = liveContestDeps(), now = new Date()) {
  const out = { rechecked: 0, readings: 0, finished: 0, errors: [] as string[] };
  if (running) return out;
  running = true;
  const clock = deps.clock ?? Date.now, stop = clock() + TICK_MS;
  try {
    const open = await db.select({ c: s.openCampaigns, winners: s.creatorPrograms.slots }).from(s.openCampaigns).innerJoin(s.creatorPrograms, eq(s.creatorPrograms.id, s.openCampaigns.programId)).where(and(eq(s.openCampaigns.kind, "contest"), eq(s.openCampaigns.status, "ended"), isNull(s.openCampaigns.resultsAt))).orderBy(asc(s.openCampaigns.updatedAt));
    let available = true;
    for (const { c, winners } of open) {
      try {
        const entries = await contestEntries(db, c.id);
        // Opening the posts again goes in order, so a copy is always compared with the entry before it.
        for (const [i, entry] of entries.entries()) {
          if (entry.claim.status !== "entered" || entry.claim.judgement?.recheckedAt) continue;
          if (clock() >= stop) break;
          const ready = await recheckEntry(db, c, entry, entries.slice(0, i), deps.read, now);
          out.rechecked++;
          if (ready) entries[i] = ready;
          else entries[i] = { ...entry, claim: { ...entry.claim, status: "checking" } };
        }
        const queue = entries.filter((e) => e.claim.status === "entered" && !!e.claim.judgement?.recheckedAt && e.claim.judgement.readings.length < CONTEST_READINGS);
        const lane = async () => {
          for (let next = queue.shift(); next; next = queue.shift()) {
            let current: Entry | null = next;
            while (available && current && (current.claim.judgement?.readings.length ?? 0) < CONTEST_READINGS && clock() < stop) {
              const r: Awaited<ReturnType<typeof readEntry>> = await readEntry(db, c, current, deps.judge, now);
              available &&= r.available;
              if (r.available) out.readings++;
              current = r.entry;
            }
          }
        };
        await Promise.all(Array.from({ length: PARALLEL }, lane));
        const state = contestState(c, await contestEntries(db, c.id), now);
        let duels: "done" | "more" | "down" = state === "ready" ? "more" : "done";
        while (duels === "more" && clock() < stop) {
          duels = await nextDuel(db, c, winners, await contestEntries(db, c.id), deps.compare, now);
          if (duels === "more") out.readings++;
        }
        if (duels === "down") available = false;
        // Scores are in but close calls can't be compared: after the limit, the scores alone decide.
        const asIs = state === "ready" && duels !== "done" && now.getTime() - closedAt(c).getTime() >= CONTEST_JUDGE_LIMIT_MS;
        if ((state === "ready" && duels === "done") || asIs || state === "owner_picks") {
          if (await finishContest(db, c.id, now, { ownerPicks: state === "owner_picks", asIs })) {
            out.finished++;
            await deps.afterResults?.(db, c.projectId).catch((e) => out.errors.push(`celo ${c.id}: ${String((e as Error).message).slice(0, 160)}`));
          }
        }
        if (!available) out.errors.push(`judge unavailable for ${c.id}`);
      } catch (e) {
        out.errors.push(`contest ${c.id}: ${String((e as Error).message ?? e).slice(0, 200)}`);
      }
    }
  } finally {
    running = false;
  }
  return out;
}
