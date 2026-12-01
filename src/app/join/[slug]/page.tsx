import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { currentUser } from "@/server/auth/current";
import { getDb } from "@/server/db/client";
import { Callout, Card, CardBody, CardHeader, LinkButton } from "@/components/ui";
import { entriesHeld, openBySlug, openParticipantCount, takenSpots } from "@/server/domain/growth/open-campaigns";
import { PROOF_NOUN, type ProofKind } from "@/lib/open-campaigns";
import { CONTEST_LIMITS, CONTEST_READINGS, RUBRIC } from "@/lib/contests";
import { ContestResults } from "@/components/features/campaigns/contest-results";
import { contestResults, entryCount } from "@/server/domain/growth/contests";
import { fmtUsdc } from "@/lib/money";

export const dynamic = "force-dynamic";
const day = (d: Date) => d.toUTCString().slice(0, 16);

async function load(slug: string) {
  const db = await getDb(), row = await openBySlug(db, slug);
  if (!row || !["live", "ended", "closed"].includes(row.campaign.status) || !row.campaign.escrowCampaignId) return null;
  const contest = row.campaign.kind === "contest";
  return { ...row, taken: await takenSpots(db, row.campaign.id), results: contest ? await contestResults(db, row.campaign) : [], entries: contest ? await entryCount(db, row.campaign.id) : 0, joined: contest ? await openParticipantCount(db, row.campaign.id) : 0, held: contest ? await entriesHeld(db, row.campaign.id) : 0 };
}
export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const row = await load((await params).slug);
  return row ? { title: `${row.campaign.title} · ${row.business}`, description: `${row.campaign.kind === "contest" ? "Win" : "Earn"} ${fmtUsdc(row.program.baseMicro)} from ${row.business}: ${row.campaign.task.slice(0, 140)}` } : { title: "Campaign not found" };
}

/** The public campaign page: what to do, what you get, when you're paid, and proof the money is already set aside. */
export default async function JoinPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params, [row, user] = await Promise.all([load(slug), currentUser()]);
  if (!row) notFound();
  const { campaign: c, program: p, business, taken, results, entries, joined, held } = row, contest = c.kind === "contest";
  const open = c.status === "live" && !!c.endsAt && c.endsAt > new Date() && (contest ? joined < CONTEST_LIMITS.maxJoins && held < CONTEST_LIMITS.maxEntries : taken < p.slots);
  const next = encodeURIComponent(`/creator/join/${slug}`);
  return <main className="mx-auto max-w-2xl space-y-5 p-5 py-12">
    <div className="space-y-2">
      <p className="text-sm text-ink-3">{contest ? `A contest by ${business}` : `${business} is paying people to help`}</p>
      <h1 className="text-3xl font-semibold tracking-tight">{c.title}</h1>
      <p className="text-lg">{contest ? `The ${p.slots === 1 ? "best post wins" : `${p.slots} best posts win`}` : "Earn"} <strong>{fmtUsdc(p.baseMicro)}</strong>{contest && p.slots > 1 ? " each" : ""} <span className="text-ink-3">(USDC is a digital dollar: 1 USDC = $1)</span></p>
      <p className="text-sm text-ink-3">{contest ? `${entries} ${entries === 1 ? "entry" : "entries"}${c.status === "live" ? " so far" : ""}` : `${Math.max(0, p.slots - taken)} of ${p.slots} spots left`} · {c.endsAt ? `${contest ? (c.status === "live" ? "entries close" : "entries closed") : "ends"} ${day(contest && c.entriesClosedAt ? c.entriesClosedAt : c.endsAt)}` : ""}</p>
    </div>

    {contest && c.resultsAt && <Card><CardHeader title="Results" description="Every entry, best first" /><CardBody><ContestResults rows={results} hash={c.resultsHash} /></CardBody></Card>}
    {contest && c.status === "ended" && !c.resultsAt && <Callout tone="info" title="Entries are closed">Every post is being scored. Results will appear here.</Callout>}

    <Card><CardHeader title="What to do" /><CardBody className="space-y-3 text-sm">
      <p className="whitespace-pre-wrap">{c.task}</p>
      <p className="text-ink-2">Then send us the link to {PROOF_NOUN[c.proofKind as ProofKind]} that shows the personal code you get when you join{c.requiredText ? <>, and the words <strong>{c.requiredText}</strong></> : ""}{contest && c.keywords.length ? <>, and {c.keywords.map((k, i) => <span key={k}>{i ? ", " : ""}<strong>{k}</strong></span>)}</> : ""}.</p>
    </CardBody></Card>

    {contest && <Card><CardHeader title="How winners are chosen" /><CardBody className="space-y-3 text-sm text-ink-2">
      <p className="whitespace-pre-wrap"><strong className="text-ink">What makes a great post:</strong> {c.criteria}</p>
      <ul className="space-y-1">{RUBRIC.map(r => <li key={r.key}><strong className="text-ink">{r.label}, up to {r.points} points.</strong> {r.guide}</li>)}</ul>
      <p>Nothing is scored until entries close. Then an AI judge reads every post {CONTEST_READINGS} times, without your name, followers or likes, and the middle score counts. {p.slots === 1 ? "The best post wins" : `The ${p.slots} best posts win`}, with at least {c.minScore ?? 0} of 100. Close calls for the last prize are compared head to head.</p>
      <p className="text-xs text-ink-3">Only the words are read, not pictures or video. Copied posts, and posts written to sway the judge, are left out. Keep your post public and unchanged until the results. Every entry&apos;s link, score and place are then shown here.</p>
    </CardBody></Card>}

    <Card><CardHeader title="How you get paid" /><CardBody className="space-y-2 text-sm text-ink-2">
      <p>1. Join and agree to the terms by signing with your wallet. Signing is free and moves no money.</p>
      <p>2. {contest ? "Post, then send us the link before entries close. GrowTendril checks your code and keywords right away, so you can fix anything missing." : "Do the task and send us the link. GrowTendril checks it, usually within a minute."}</p>
      <p>3. {contest ? "If you win, the prize waits 3 days." : "Once approved, the reward waits 3 days."} During that time {business} can still object. After that you can collect it yourself, or we send it to your wallet within a day.</p>
      <p>{contest ? "One entry per person and per wallet." : "One reward per person and per wallet."}</p>
    </CardBody></Card>

    <Card><CardHeader title="The money is already set aside" /><CardBody className="space-y-2 text-sm text-ink-2">
      <p>{business} put {fmtUsdc(p.baseMicro * p.slots)} into a contract on the Celo network before this page went live. It can only go to approved people, or back to {business} after the campaign.</p>
      <p className="flex flex-wrap gap-3 text-xs">
        {c.fundingTx && <a className="underline" href={`https://celoscan.io/tx/${c.fundingTx}`} target="_blank" rel="noopener noreferrer">See the deposit on Celoscan</a>}
        {c.escrowContract && <a className="underline" href={`https://celoscan.io/address/${c.escrowContract}`} target="_blank" rel="noopener noreferrer">See the contract</a>}
      </p>
    </CardBody></Card>

    <Card><CardHeader title="You need a wallet on Celo" /><CardBody className="space-y-2 text-sm text-ink-2">
      <p>Your reward goes to a wallet you control. The easiest is <a className="underline" href="https://www.opera.com/products/minipay" target="_blank" rel="noopener noreferrer">MiniPay</a> (inside Opera Mini, on Android and iPhone). <a className="underline" href="https://valora.xyz" target="_blank" rel="noopener noreferrer">Valora</a> or MetaMask work too. You don&apos;t need any money in it to join.</p>
    </CardBody></Card>

    {open ? <div className="flex flex-wrap gap-3">
      {user ? <LinkButton href={`/creator/join/${slug}`} variant="primary">{contest ? "Enter the contest" : "Join this campaign"}</LinkButton>
        : <><LinkButton href={`/signup?next=${next}`} variant="primary">{contest ? "Enter the contest" : "Join this campaign"}</LinkButton><LinkButton href={`/login?next=${next}`}>I already have an account</LinkButton></>}
    </div> : <Callout tone="info" title={contest ? (c.status === "live" && !!c.endsAt && c.endsAt > new Date() ? "This contest is full" : "Entries are closed") : c.status === "live" && taken >= p.slots ? "All spots are taken" : "This campaign has ended"}>{user ? <a className="underline" href="/creator">See your campaigns</a> : "Thanks for your interest."}</Callout>}
    <p className="text-xs text-ink-3">You join as a participant. You don&apos;t need a business account.</p>
  </main>;
}
