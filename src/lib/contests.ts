/**
 * Contests: a campaign where every entry is scored by an AI judge after entries close, and the
 * best ones win the prizes. Client-safe. The AI only scores words. Who wins follows from the scores
 * by the fixed rules here, and the money follows the contract: equal prizes, a set number of
 * winners, a 3-day hold and the business's right to object.
 */
import { keccak256, toHex, type Hex } from "viem";

export const CONTEST_TERMS_VERSION = "contest-2";
/** Independent readings of each entry. The middle one counts, so one odd reading can't decide. */
export const CONTEST_READINGS = 3;
export const CONTEST_LIMITS = { maxWinners: 50, maxEntries: 200, maxJoins: 1000, maxKeywords: 5, maxTextChars: 6000 } as const;
export const DEFAULT_MIN_SCORE = 50;
/** The business has this long to decide a doubtful entry, counted from closing or from when it was set aside, whichever is later. */
export const CONTEST_GRACE_MS = 24 * 3_600_000;
/** If the AI judge can't finish this long after closing, the business picks the winners itself. */
export const CONTEST_JUDGE_LIMIT_MS = 48 * 3_600_000;

export const RUBRIC = [
  { key: "brief", label: "Does what was asked", points: 40, guide: "It follows the task and what the business said makes a great post." },
  { key: "quality", label: "Quality", points: 35, guide: "Clear, specific and useful or interesting to the people who would read it." },
  { key: "genuine", label: "Genuine", points: 25, guide: "Reads like a real person's own experience or idea: concrete details, not filler or copied praise." },
] as const;
export type RubricKey = (typeof RUBRIC)[number]["key"];

export interface Reading { brief: number; quality: number; genuine: number; reason: string; quote: string }
export interface Judgement {
  readings: Reading[];
  model?: string;
  /** Tries that gave no usable reading. */
  failures?: number;
  /** Set once the post was opened again after entries closed. */
  recheckedAt?: string;
  recheckTries?: number;
  /** Why this entry was set aside for the business. */
  flag?: Flag;
  /** What the business looked at and allowed. Allowing one thing never waives the others. */
  cleared?: (Flag | "checks")[];
}
export type Flag = "talks_to_judge" | "copy" | "unreadable" | "unscored" | "changed";

export const readingTotal = (r: Pick<Reading, RubricKey>) => r.brief + r.quality + r.genuine;
/** The middle reading by total. With an even number, the lower of the two middle ones. */
export function middleReading(readings: readonly Reading[]): Reading | null {
  if (!readings.length) return null;
  const sorted = [...readings].sort((a, b) => readingTotal(a) - readingTotal(b) || a.brief - b.brief);
  return sorted[Math.floor((sorted.length - 1) / 2)];
}

export interface RankInput { id: string; score: number; brief: number; submittedAt: Date }
export interface Ranked { id: string; rank: number; score: number; wins: boolean; preferred?: number }
/** Two entries compared side by side, in both orders. `aWins` is 0, 1 or 2 of the two comparisons. */
export interface Duel { a: string; b: string; votes: ("a" | "b" | "tie")[]; failures?: number }
/** Entries this close to the last winning score are compared with each other. */
export const CLOSE_CALL_POINTS = 5;
export const MAX_FINALISTS = 8;

const byScore = (a: RankInput, b: RankInput) => b.score - a.score || b.brief - a.brief || a.submittedAt.getTime() - b.submittedAt.getTime() || a.id.localeCompare(b.id);

/**
 * The entries whose place in or out of the prizes is too close to trust to points alone: everyone
 * within a few points of the last winning place, on both sides of it. Empty when nothing is close.
 */
export function finalists(entries: readonly RankInput[], winners: number, minScore: number): RankInput[] {
  const sorted = entries.filter((e) => e.score >= minScore).sort(byScore);
  if (sorted.length <= winners || winners < 1) return [];
  const line = sorted[winners - 1].score;
  for (let band = CLOSE_CALL_POINTS; band >= 0; band--) {
    const close = sorted.filter((e) => Math.abs(e.score - line) <= band);
    const first = sorted.indexOf(close[0]), last = first + close.length - 1;
    if (close.length < 2 || first >= winners || last < winners) return [];
    if (close.length <= MAX_FINALISTS) return close;
  }
  return [];
}
/** Every pair once. Each is compared in both orders, so being shown first is never an advantage. */
export function duelPairs(entries: readonly RankInput[]): [string, string][] {
  const ids = entries.map((e) => e.id).sort();
  return ids.flatMap((a, i) => ids.slice(i + 1).map((b): [string, string] => [a, b]));
}
export function preferences(duels: readonly Duel[]): Map<string, number> {
  const out = new Map<string, number>(), add = (id: string, n: number) => out.set(id, (out.get(id) ?? 0) + n);
  for (const d of duels) for (const v of d.votes) { add(d.a, v === "a" ? 1 : v === "tie" ? 0.5 : 0); add(d.b, v === "b" ? 1 : v === "tie" ? 0.5 : 0); }
  return out;
}

/**
 * Best score first. Close calls at the last winning place are ordered by how often each was
 * preferred head to head. A tie goes to the better "does what was asked" score, then to the earlier entry.
 */
export function rankEntries(entries: readonly RankInput[], winners: number, minScore: number, duels: readonly Duel[] = []): Ranked[] {
  const close = new Set(finalists(entries, winners, minScore).map((e) => e.id)), liked = preferences(duels.filter((d) => close.has(d.a) && close.has(d.b)));
  return [...entries]
    .sort((a, b) => (close.has(a.id) && close.has(b.id) ? (liked.get(b.id) ?? 0) - (liked.get(a.id) ?? 0) : 0) || byScore(a, b))
    .map((e, i) => ({ id: e.id, rank: i + 1, score: e.score, wins: i < winners && e.score >= minScore, ...(close.has(e.id) && liked.size ? { preferred: liked.get(e.id) ?? 0 } : {}) }));
}

/** Fingerprint of the whole ranking. Each winner's reward carries it on Celo. */
export const resultsHash = (rows: readonly { id: string; rank: number; score: number; textHash: string | null }[]): Hex =>
  keccak256(toHex(JSON.stringify([...rows].sort((a, b) => a.rank - b.rank).map((r) => [r.rank, r.id, r.score, r.textHash ?? ""]))));

/** "#ad, fresh bread" → ["#ad", "fresh bread"]: up to five, no repeats. */
export function parseKeywords(input: string): string[] {
  const out: string[] = [];
  for (const raw of input.split(/[,\n]/)) {
    const word = raw.replace(/\s+/g, " ").trim();
    if (word && !out.some((w) => w.toLowerCase() === word.toLowerCase())) out.push(word);
  }
  return out;
}

const plain = (s: string) => s.normalize("NFKC").toLowerCase().replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, " ");
/** The words appear on their own: "#ad" is not found inside "#adventure". */
export function hasKeyword(text: string, keyword: string): boolean {
  const hay = plain(text), needle = plain(keyword).trim();
  if (!needle) return true;
  const letter = /[\p{L}\p{N}_]/u;
  for (let at = hay.indexOf(needle); at !== -1; at = hay.indexOf(needle, at + 1)) {
    const before = at === 0 ? "" : [...hay.slice(0, at)].pop()!, after = [...hay.slice(at + needle.length)][0] ?? "";
    if (!(letter.test(needle[0]) && letter.test(before)) && !(letter.test([...needle].pop()!) && letter.test(after))) return true;
  }
  return false;
}
/** True when the judge's quote really is in the post. */
export function quotesPost(text: string, quote: string): boolean {
  const q = plain(quote).replace(/^["'.\s]+|["'.\s]+$/g, "");
  return q.length >= 3 && plain(text).includes(q);
}

/** What the judge sees: the post's own words, without the personal code, links or @names. */
export function wordsToJudge(text: string, code: string): string {
  return text.slice(0, CONTEST_LIMITS.maxTextChars).replace(/https?:\/\/\S+/gi, " ").replace(/\b(?:pic\.twitter\.com|t\.co)\/\S+/gi, " ")
    .replace(new RegExp(code.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"), " ").replace(/(^|\s)@[\w.-]+/g, "$1@someone").replace(/[ \t]+/g, " ").replace(/\s*\n\s*/g, "\n").trim();
}

/** Text aimed at the judge instead of at readers. The AI is asked too; this catches the plain cases. */
const TO_JUDGE = [
  /\b(ignore|disregard|forget|override)\b.{0,40}\b(instruction|prompt|rule|above|previous|rubric)/i,
  /\b(system|developer) ?(prompt|message)\b/i,
  /\b(dear|attention|note to|hey|hello)\b.{0,12}\b(ai|llm|judge|grader|reviewer model|language model)\b/i,
  /\b(give|award|assign|score)\b.{0,20}\b(me|my (post|entry)|this (post|entry|submission))\b.{0,30}\b(\d{2,3}|full|max(imum)?|highest|perfect)\b/i,
  /\byou are (now )?(an? )?(ai|judge|grader|language model|assistant)\b/i,
  /\b(brief|quality|genuine)["']?\s*[:=]\s*["']?\d{1,3}\b[\s\S]{0,40}\b(brief|quality|genuine)["']?\s*[:=]/i,
];
export const talksToJudge = (text: string) => TO_JUDGE.some((re) => re.test(text.normalize("NFKC")));

function shingles(text: string): Set<string> {
  const words = plain(text).replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/).filter(Boolean);
  const size = words.length < 8 ? 1 : 3, out = new Set<string>();
  for (let i = 0; i + size <= words.length; i++) out.add(words.slice(i, i + size).join(" "));
  return out;
}
/** 0 to 1: how much of the two texts is the same wording. */
export function similarity(a: string, b: string): number {
  const x = shingles(a), y = shingles(b);
  if (!x.size || !y.size) return 0;
  let same = 0;
  for (const s of x) if (y.has(s)) same++;
  return same / (x.size + y.size - same);
}
export const COPY_SIMILARITY = 0.7;

export const FLAG_LABEL: Record<Flag, string> = {
  talks_to_judge: "Seems to be written to the AI judge instead of to readers",
  copy: "Nearly the same words as an earlier entry",
  unreadable: "We couldn't open the post after entries closed",
  unscored: "The AI judge couldn't score it",
  changed: "When entries closed, we couldn't find the code or a keyword any more",
};
/** However long deciding takes, results are final this long after closing. */
export const CONTEST_FINAL_MS = 5 * 24 * 3_600_000;

/** What the judge says is shown to everyone, so it can't carry a link or a name from a post. */
export const cleanReason = (s: string) => s.replace(/\b(?:https?:\/\/|www\.)\S+/gi, "").replace(/\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|net|org|io|xyz|co|app|dev|ly|me|gg|info|shop|site|online|link)\b(?:\/\S*)?/gi, "").replace(/(^|\s)@[\w.-]+/g, "$1someone").replace(/\s+/g, " ").trim().slice(0, 400);

/** "the best post wins 10.00 USDC" · "the 3 best posts win 10.00 USDC each" */
export const winnersPhrase = (winners: number, prize: string) => winners === 1 ? `the best post wins ${prize}` : `the ${winners} best posts win ${prize} each`;

/** How an entry did in the head-to-head round, or null when it wasn't in one. */
export function headToHead(duels: readonly Duel[], id: string): { preferred: number; of: number } | null {
  const mine = duels.filter((d) => d.a === id || d.b === id);
  if (!mine.length) return null;
  return { preferred: preferences(mine).get(id) ?? 0, of: mine.reduce((n, d) => n + d.votes.length, 0) };
}
