import { and, asc, eq, isNull } from "drizzle-orm";
import type { DB } from "@/server/db/client";
import * as s from "@/server/db/schema";
import { CONTEST_JUDGE_LIMIT_MS, CONTEST_READINGS } from "@/lib/contests";
import { contestCompare, contestJudge, type Compare, type Judge } from "@/server/domain/growth/contest-judge";
import { closedAt, contestEntries, contestState, finishContest, nextDuel, readEntry, recheckEntry } from "@/server/domain/growth/contests";
import { proofReader, type ProofReader } from "@/server/domain/growth/open-proof";

export interface ContestDeps { judge: Judge; compare: Compare; read: ProofReader; afterResults?: (db: DB, projectId: string) => Promise<unknown>; clock?: () => number }
/** Saves the results receipt on Celo for workspaces that have a Payout account. */
async function saveOnCelo(db: DB, projectId: string) {
  const { syncWorkspaceToChain } = await import("@/server/integrations/celo/protocol");
  await syncWorkspaceToChain(db, projectId);
}
export const liveContestDeps = (): ContestDeps => ({ judge: contestJudge(), compare: contestCompare(), read: proofReader(), afterResults: saveOnCelo });

/** At most this long and this many readings a tick, so a big contest is judged over several minutes. */
const TICK_MS = 40_000;
const MAX_READINGS = 24;
let running = false;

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
        for (const [i, entry] of entries.entries()) {
          if (entry.claim.status !== "entered") continue;
          let current: typeof entry | null = entry;
          if (!entry.claim.judgement?.recheckedAt) {
            if (clock() >= stop) break;
            current = await recheckEntry(db, c, entry, entries.slice(0, i), deps.read, now);
            out.rechecked++;
            // Later entries are compared with this one's fresh words.
            if (current) entries[i] = current;
          }
          while (available && current && (current.claim.judgement?.readings.length ?? 0) < CONTEST_READINGS && out.readings < MAX_READINGS && clock() < stop) {
            const r: Awaited<ReturnType<typeof readEntry>> = await readEntry(db, c, current, deps.judge, now);
            available = r.available;
            if (r.available) out.readings++;
            current = r.entry;
          }
        }
        const state = contestState(c, await contestEntries(db, c.id), now);
        let duels: "done" | "more" | "down" = state === "ready" ? "more" : "done";
        while (duels === "more" && out.readings < MAX_READINGS && clock() < stop) {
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
