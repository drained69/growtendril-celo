"use client";
import { useActionState, useEffect, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Button, Field, Input, Select, Textarea } from "@/components/ui";
import { toast } from "@/components/ui/toast";
import { keepValues } from "@/components/ui/submit";
import type { ActionResult } from "@/server/actions/_common";
import { createOpenCampaignAction, joinOpenCampaignAction, openAgreementAction, rejectOpenClaimAction, submitOpenClaimAction } from "@/server/actions/open-campaigns";
import { OPEN_LIMITS, PROOF_KINDS, PROOF_LABEL, type CampaignKind } from "@/lib/open-campaigns";
import { CONTEST_LIMITS, DEFAULT_MIN_SCORE, RUBRIC } from "@/lib/contests";
import { walletError } from "@/lib/celo-browser";
import { discoverWallets, signWithWallet, WalletSignError, type BrowserWallet } from "@/lib/wallet-sign";

type FormAction = (previous: unknown, form: FormData) => Promise<ActionResult>;
function ActionForm({ action: server, children, label, variant = "primary", size }: { action: FormAction; children: ReactNode; label: string; variant?: "primary" | "secondary" | "danger"; size?: "xs" | "sm" | "md" }) {
  const [state, action, pending] = useActionState(server, null);
  const router = useRouter();
  useEffect(() => {
    if (!state?.ok) return;
    toast.success(state.message ?? "Saved");
    const url = (state.data as { url?: string } | undefined)?.url;
    if (url) router.push(url);
    router.refresh();
  }, [state, router]);
  return <form action={action} onSubmit={keepValues(action)} className="space-y-3">
    <fieldset disabled={pending} className="space-y-3">{children}<Button type="submit" variant={variant} size={size} loading={pending}>{label}</Button></fieldset>
    {state && !state.ok && <p role="alert" className="text-sm text-critical">{state.error}</p>}
  </form>;
}

const KINDS = [
  { kind: "everyone", name: "Pay everyone", text: "Each person who does it right gets the same reward." },
  { kind: "contest", name: "Contest", text: "AI scores every post. The best ones win." },
] as const;

export function NewOpenCampaignForm({ contests = true }: { contests?: boolean }) {
  const [kind, setKind] = useState<CampaignKind>("everyone");
  const [reward, setReward] = useState("2"), [people, setPeople] = useState("10");
  const contest = kind === "contest";
  const choose = (next: CampaignKind) => {
    if (next === kind) return;
    setKind(next);
    setReward(next === "contest" ? "10" : "2"); setPeople(next === "contest" ? "3" : "10");
  };
  const total = (Number(reward) || 0) * (Number(people) || 0);
  const tooMuch = total > OPEN_LIMITS.maxTotalMicro / 1e6 || Number(reward) > OPEN_LIMITS.maxRewardMicro / 1e6;
  return <ActionForm action={createOpenCampaignAction} label="Save and continue">
    <fieldset className="space-y-2">
      <legend className="text-[12.5px] font-medium text-ink">Who gets paid?</legend>
      <div className="grid gap-3 sm:grid-cols-2">{KINDS.map(k => {
        const off = k.kind === "contest" && !contests;
        return <label key={k.kind} className={`cursor-pointer rounded-2xl border p-4 text-sm ${kind === k.kind ? "border-accent bg-accent/[0.06]" : "border-line"} ${off ? "cursor-not-allowed opacity-50" : ""}`}>
          <span className="flex items-center gap-2 font-medium"><input type="radio" name="kind" value={k.kind} checked={kind === k.kind} disabled={off} onChange={() => choose(k.kind)} className="accent-[var(--color-accent)]" />{k.name}</span>
          <span className="mt-1 block text-xs text-ink-3">{off ? "Not available on this server: the AI judge isn't switched on." : k.text}</span>
        </label>;
      })}</div>
    </fieldset>
    <Field label={contest ? "Contest name" : "Campaign name"} htmlFor="oc-title" hint={contest ? "People see this on the contest page." : "People see this on the campaign page."}><Input id="oc-title" name="title" required minLength={3} maxLength={80} placeholder={contest ? "Best post about our sourdough" : "Tell your friends about our bakery"} /></Field>
    <Field label={contest ? "What should people post?" : "What should people do?"} htmlFor="oc-task" hint={contest ? "What you're asking for. The judge scores how well each post does this." : "Be specific. For example: post a photo of your order and say what you liked."}><Textarea id="oc-task" name="task" rows={4} required minLength={20} maxLength={1500} placeholder={contest ? "Post about a time our bread made a meal better." : "Post about your visit to our shop with a photo, and say what you liked."} /></Field>
    {contest && <Field label="What makes a great post?" htmlFor="oc-criteria" hint="Tell the judge what you value, in plain words. People see this before they enter."><Textarea id="oc-criteria" name="criteria" rows={3} required minLength={20} maxLength={800} placeholder="A real moment, told in a fresh way. Specific details beat general praise." /></Field>}
    {contest && <Field label="Keywords every post must include (optional)" htmlFor="oc-keywords" hint={`Up to ${CONTEST_LIMITS.maxKeywords}, separated by commas. Add #ad so readers know the post can win money.`}><Input id="oc-keywords" name="keywords" maxLength={400} defaultValue="#ad" placeholder="#ad, sourdough" /></Field>}
    <div className="grid gap-4 sm:grid-cols-2">
      <Field label={contest ? "Where do they post?" : "How do they prove it?"} htmlFor="oc-proof" hint={contest ? "The judge reads the words, not pictures or video. On X it reads about the first 280 characters." : undefined}><Select id="oc-proof" name="proofKind" defaultValue="x">{PROOF_KINDS.map(k => <option key={k} value={k}>{PROOF_LABEL[k]}</option>)}</Select></Field>
      {!contest && <Field label="Words the post must include (optional)" htmlFor="oc-text" hint="For example #ad, so readers know it's paid."><Input id="oc-text" name="requiredText" maxLength={40} placeholder="#ad" /></Field>}
      <Field label={contest ? "How many winners" : "How many people"} htmlFor="oc-people" hint={contest ? "The top entries win. Anyone can enter." : undefined}><Input id="oc-people" name="people" type="number" min={1} max={contest ? CONTEST_LIMITS.maxWinners : OPEN_LIMITS.maxPeople} step={1} required value={people} onChange={e => setPeople(e.target.value)} /></Field>
      <Field label={contest ? "Prize per winner (USDC)" : "Reward per person (USDC)"} htmlFor="oc-reward" hint="USDC is a digital dollar: 1 USDC = $1."><Input id="oc-reward" name="reward" inputMode="decimal" required value={reward} onChange={e => setReward(e.target.value)} pattern="^\d+(\.\d{1,6})?$" /></Field>
      {contest && <Field label="Lowest score that can win" htmlFor="oc-min" hint="Out of 100. Prizes nobody earns come back to you."><Input id="oc-min" name="minScore" type="number" min={0} max={100} step={1} required defaultValue={DEFAULT_MIN_SCORE} /></Field>}
      <Field label={contest ? "Entries close in (days)" : "Ends in (days)"} htmlFor="oc-days" hint="The end date is fixed when you set the money aside."><Input id="oc-days" key={kind} name="days" type="number" min={1} max={OPEN_LIMITS.maxDays} step={1} required defaultValue={contest ? 7 : 14} /></Field>
    </div>
    <div aria-live="polite" className="rounded-2xl border border-line p-4 text-sm space-y-1.5">
      <p>You&apos;ll set aside <strong>${total.toFixed(2)}</strong> in USDC from your own wallet.</p>
      {contest
        ? <p className="text-xs text-ink-3">After entries close, an AI judge scores every post out of 100: {RUBRIC.map(r => `${r.label.toLowerCase()} (${r.points})`).join(", ")}. The top {Number(people) > 0 ? Number(people) : ""} win the same prize each. You can object to any winner for 3 days before they&apos;re paid.</p>
        : <p className="text-xs text-ink-3">Each spot pays one person once. GrowTendril checks every claim and you can object to any approved reward for 3 days before it&apos;s paid. Money nobody earned comes back to you 7 days after the campaign ends.</p>}
      {tooMuch && <p className="text-critical">For now a campaign can set aside at most ${OPEN_LIMITS.maxTotalMicro / 1e6} and pay at most ${OPEN_LIMITS.maxRewardMicro / 1e6} per person.</p>}
    </div>
  </ActionForm>;
}

export function ProofForm({ participantId, label = "Send my proof", placeholder }: { participantId: string; label?: string; placeholder: string }) {
  return <ActionForm action={submitOpenClaimAction.bind(null, participantId)} label={label}>
    <Field label="Link to your post" htmlFor={`proof-${participantId}`} hint="It must be public, so we can open it without signing in."><Input id={`proof-${participantId}`} name="url" type="url" required placeholder={placeholder} /></Field>
  </ActionForm>;
}

/** Owner: turn down a claim (or object to an approved one not yet on Celo), with a reason the person sees. */
export function RejectClaimForm({ programId, claimId, label }: { programId: string; claimId: string; label: string }) {
  const [open, setOpen] = useState(false);
  if (!open) return <Button size="xs" variant="ghost" onClick={() => setOpen(true)}>{label}</Button>;
  return <ActionForm action={rejectOpenClaimAction.bind(null, programId, claimId)} label={label} variant="danger" size="xs">
    <Input aria-label="Reason" name="reason" required minLength={5} maxLength={300} placeholder="Why? The person will see this." />
  </ActionForm>;
}

/** Participant: connect the payout wallet, sign the plain agreement (free), and join. */
export function JoinOpenCampaign({ slug }: { slug: string }) {
  const router = useRouter();
  // null until the installed wallets have had a moment to introduce themselves.
  const [wallets, setWallets] = useState<BrowserWallet[] | null>(null);
  const [busy, setBusy] = useState(""), [step, setStep] = useState(""), [error, setError] = useState(""), [preview, setPreview] = useState("");
  useEffect(() => { let on = true; void discoverWallets().then(found => { if (on) setWallets(found); }); return () => { on = false; }; }, []);
  async function run(wallet: BrowserWallet) {
    setBusy(wallet.id); setError(""); setPreview("");
    try {
      const { account, signature, prepared } = await signWithWallet(wallet, async account => {
        const agreement = await openAgreementAction(slug, account);
        if (!agreement.ok) throw new WalletSignError(agreement.error);
        return agreement.data!;
      }, {
        connecting: () => setStep("Connecting your wallet…"),
        permission: () => setStep("Your wallet needs your OK to use this account here. Choose the account in your wallet."),
        signing: prepared => { setPreview(prepared.message); setStep("Sign the agreement in your wallet. It's free and moves no money."); },
      });
      setStep("Saving…");
      const joined = await joinOpenCampaignAction(slug, account, prepared.issuedAt, signature);
      if (!joined.ok) throw new Error(joined.error);
      toast.success(joined.message ?? "You've joined");
      router.refresh();
    } catch (e) { setError(e instanceof WalletSignError ? e.message : walletError(e)); }
    finally { setBusy(""); setStep(""); }
  }
  const several = (wallets?.length ?? 0) > 1;
  return <div className="space-y-3">
    {several && <p className="text-sm text-ink-2">Choose the wallet you want to be paid in:</p>}
    <div className="flex flex-wrap gap-2">
      {wallets?.map(w => <Button key={w.id} variant={several ? "secondary" : "primary"} loading={busy === w.id} disabled={!!busy} onClick={() => run(w)}>{several ? `Use ${w.name} and agree` : "Connect wallet and agree"}</Button>)}
      {wallets === null && <Button variant="primary" disabled>Connect wallet and agree</Button>}
    </div>
    {wallets?.length === 0 && <p role="alert" className="text-sm text-ink-2">No wallet found in this browser. Open this page inside a wallet app, or in a browser with a wallet such as MetaMask.</p>}
    {step && <p role="status" className="text-sm text-ink-2">{step}</p>}
    {preview && <pre className="whitespace-pre-wrap rounded-xl bg-surface-2 p-3 text-xs text-ink-2">{preview}</pre>}
    {error && <p role="alert" className="text-sm text-critical">{error}</p>}
  </div>;
}
