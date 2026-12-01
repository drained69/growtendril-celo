import { Badge } from "@/components/ui";
import { RUBRIC, readingTotal, type Reading } from "@/lib/contests";

export interface ResultRow { id: string; rank: number; score: number; url: string; won: boolean; turnedDown: boolean; status: string; reading: Reading | null; duel: { preferred: number; of: number } | null; tx: string | null }

/** The three parts of a score, as "31 of 40". */
export function ScoreParts({ reading }: { reading: Reading }) {
  return <dl className="grid gap-x-4 gap-y-1 text-xs sm:grid-cols-3">{RUBRIC.map(r => <div key={r.key} className="flex justify-between gap-2 sm:block"><dt className="text-ink-3">{r.label}</dt><dd className="num text-ink">{reading[r.key]} of {r.points}</dd></div>)}</dl>;
}

/** Every judged entry in order. Public once the results are final. */
export function ContestResults({ rows, hash, mine }: { rows: ResultRow[]; hash: string | null; mine?: string | null }) {
  if (!rows.length) return <p className="text-sm text-ink-3">No entry was ranked.</p>;
  return <div className="space-y-3">
    <ol className="space-y-3">{rows.map(r => <li key={r.id} className={`rounded-2xl border p-4 ${r.won ? "border-accent" : "border-line"}`}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="font-medium"><span className="num mr-2 text-lg">#{r.rank}</span>{r.id === mine ? "Your entry" : "Entry"} {r.won && <Badge tone="good">Winner</Badge>}{r.status === "objected" && <Badge tone="bad">The business objected</Badge>}{r.turnedDown && <Badge tone="bad">The business turned it down</Badge>}</span>
        <span className="num text-sm"><strong className="text-lg">{r.score}</strong> <span className="text-ink-3">of 100</span></span>
      </div>
      {r.reading && <div className="mt-2 space-y-2">
        <ScoreParts reading={r.reading} />
        {r.reading.quote && <p className="text-sm italic text-ink-2">&ldquo;{r.reading.quote}&rdquo;</p>}
        <p className="text-xs text-ink-3">{r.reading.reason || (readingTotal(r.reading) ? "" : "Nothing to judge in this post.")}</p>
      </div>}
      {r.duel && <p className="mt-2 text-xs text-ink-3">Close call: preferred in {r.duel.preferred} of {r.duel.of} head-to-head comparisons.</p>}
      <p className="mt-2 flex flex-wrap gap-3 text-xs">
        <a className="underline" href={r.url} target="_blank" rel="noopener noreferrer nofollow">See the post</a>
        {r.tx && <a className="underline" href={`https://celoscan.io/tx/${r.tx}`} target="_blank" rel="noopener noreferrer">Prize on Celoscan</a>}
      </p>
    </li>)}</ol>
    {hash && <p className="break-all text-[11px] text-ink-3">Fingerprint of this ranking, stored with each prize on Celo: {hash}</p>}
  </div>;
}
