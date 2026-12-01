import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { ArrowRight, ArrowUpRight, Beaker, CircleStop, ClipboardPen, CreditCard, FileText, Gauge, Hand, Link2, PackageCheck, Play, Rocket, Search } from "lucide-react";
import { requireProject } from "@/server/auth/current";
import { can } from "@/server/auth/access";
import { schema as s } from "@/server/db/client";
import { experimentSpend } from "@/server/domain/agent/ledger";
import { buildUtmUrl, CONVERSION_EVENTS, EVENT_LABEL, type ConversionEventType } from "@/server/domain/growth/attribution-links";
import { txExplorerUrl } from "@/server/integrations/celo/config";
import { launchExperimentAction, startExperimentAction, stopExperimentAction } from "@/server/actions/growth";
import { deliveryEvidence, experimentCommitted, isPayableAddress } from "@/server/domain/growth/experiments";
import { loadPolicy } from "@/server/domain/agent/ledger";
import { DEFAULT_POLICY } from "@/server/domain/agent/policy";
import { fmtUsdc } from "@/lib/money";
import { relTime } from "@/lib/time";
import { Badge, Callout, Card, CardBody, CardFooter, CardHeader, ExternalLink, KeyValue, LinkButton, ModeBadge, PageHeader, Progress, Stat, StatusBadge, Table, TxStateBadge, shortHash } from "@/components/ui";
import { CopyButton, CopyField } from "@/components/ui/copy";
import { EvidenceList } from "@/components/features/intel/evidence";
import { ActionButton } from "@/components/features/agent/action-button";
import { ChainCheckBadge } from "@/components/features/wallet/chain-check-badge";
import { ManualConversionForm } from "@/components/features/experiments/manual-conversion";
import { RecipientForm } from "@/components/features/experiments/recipient-form";
import { DeliveryForm } from "@/components/features/experiments/delivery-form";
import { ProposalForm } from "@/components/features/experiments/proposal-form";
import { appOrigin } from "@/server/lib/origin";
import { RAIL_LABEL } from "@/lib/rails";

const RAIL = RAIL_LABEL;

export default async function Experiment({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { project, role, db } = await requireProject();
  const [x] = await db.select().from(s.experiments).where(and(eq(s.experiments.id, id), eq(s.experiments.projectId, project.id)));
  if (!x) notFound();
  if (x.channel === "creator_program") {
    const [program] = await db.select().from(s.creatorPrograms).where(eq(s.creatorPrograms.experimentId, x.id));
    if (program) redirect(`/app/campaigns/${program.id}`);
  }
  const [[camp], spent, txs, funnel, ev, [manual], [webhook], [workspaceWebhook]] = await Promise.all([
    db.select().from(s.campaigns).where(eq(s.campaigns.experimentId, x.id)),
    experimentSpend(db, x.id),
    db.select().from(s.transactions).where(and(eq(s.transactions.experimentId, x.id), eq(s.transactions.projectId, project.id))).orderBy(desc(s.transactions.createdAt)),
    db
      .select({ type: s.conversionEvents.eventType, n: sql<number>`count(distinct coalesce(${s.conversionEvents.visitorId}, ${s.conversionEvents.id}))::int` })
      .from(s.attribution)
      .innerJoin(s.conversionEvents, eq(s.attribution.conversionEventId, s.conversionEvents.id))
      .where(eq(s.attribution.experimentId, x.id))
      .groupBy(s.conversionEvents.eventType),
    x.evidenceIds.length ? db.select().from(s.evidence).where(and(inArray(s.evidence.id, x.evidenceIds), eq(s.evidence.projectId, project.id))) : Promise.resolve([]),
    db
      .select({ n: sql<number>`count(*)::int` })
      .from(s.attribution)
      .innerJoin(s.conversionEvents, eq(s.attribution.conversionEventId, s.conversionEvents.id))
      .where(and(eq(s.attribution.experimentId, x.id), eq(s.conversionEvents.source, "manual"), eq(s.conversionEvents.eventType, x.successEvent))),
    db
      .select({ n: sql<number>`count(distinct coalesce(${s.conversionEvents.visitorId}, ${s.conversionEvents.id}))::int` })
      .from(s.attribution)
      .innerJoin(s.conversionEvents, eq(s.attribution.conversionEventId, s.conversionEvents.id))
      .where(and(eq(s.attribution.experimentId, x.id), eq(s.conversionEvents.source, "webhook"), eq(s.conversionEvents.eventType, x.successEvent))),
    db.select({ at: s.conversionEvents.occurredAt }).from(s.conversionEvents)
      .where(and(eq(s.conversionEvents.projectId, project.id), eq(s.conversionEvents.source, "webhook"), eq(s.conversionEvents.dataMode, "LIVE")))
      .orderBy(desc(s.conversionEvents.occurredAt)).limit(1),
  ]);
  const [kol] = camp?.kolId ? await db.select({ id: s.kols.id, handle: s.kols.handle, payoutAddress: s.kols.payoutAddress }).from(s.kols).where(eq(s.kols.id, camp.kolId)) : [];
  const recipient = kol ? kol.payoutAddress : x.recipientAddress;
  const payable = isPayableAddress(recipient);
  const [{ committedMicro }, policy, delivery] = await Promise.all([experimentCommitted(db, x.id), loadPolicy(db, project.id).catch(() => DEFAULT_POLICY), deliveryEvidence(db, x)]);
  const firstEnd = Math.min(x.stopAfterSpendMicro, x.budgetMicro);
  // A test pays once, or half now and half when the work is live — never more than two payments.
  const split = firstEnd < x.budgetMicro;
  const next = committedMicro < firstEnd ? { tranche: "first" as const, amount: firstEnd - committedMicro } : committedMicro < x.budgetMicro ? { tranche: "second" as const, amount: x.budgetMicro - committedMicro } : null;
  // Said up front: a payment above the largest single payment is refused, not split further.
  const tooBig = !!next && next.amount > policy.hardCeilingMicro;
  const payLabel = (amount: number) => (split ? `Pay ${fmtUsdc(amount)} now` : `Pay ${fmtUsdc(amount)}`);
  const conv = funnel.find((f) => f.type === x.successEvent)?.n ?? 0;
  const origin = await appOrigin();
  const link = camp?.destinationUrl ? buildUtmUrl(camp.destinationUrl, { source: camp.utmSource, medium: camp.utmMedium, campaign: camp.utmCampaign, ref: camp.referralCode }) : null;
  const firstPaid = txs.some((t) => t.state !== "REJECTED" && t.state !== "DENIED" && t.state !== "FAILED");
  const operate = can(role, "operate");
  // The second half is paid when the work is live: the link to it has to be on record first.
  const awaitingDelivery = next?.tranche === "second" && !delivery;
  const cpa = conv ? Math.round(spent / conv) : null;
  const overStop = cpa != null && spent >= x.stopAfterSpendMicro && cpa > x.stopMaxCpaMicro;
  const outcome = x.outcome as { reason?: string; verdict?: string } | null;
  const testBody = camp ? JSON.stringify({ event: x.successEvent, ref: camp.referralCode, visitorId: "test_visitor_123", idempotencyKey: `dryrun-${x.id.slice(0, 12)}`, dryRun: true }) : null;
  const testCurl = testBody ? `BODY='${testBody}'\nT=$(date +%s)\nSIG=$(printf '%s' "$T.$BODY" | openssl dgst -sha256 -hmac "$GROWTENDRIL_WEBHOOK_SECRET" | sed 's/^.* //')\ncurl -X POST ${origin}/api/events -H 'content-type: application/json' -H 'x-growtendril-project: ${project.id}' -H "x-growtendril-signature: t=$T,v1=$SIG" -d "$BODY"` : null;

  return (
    <div className="space-y-4">
      <PageHeader
        crumbs={[
          { label: "Tests", href: "/app/experiments" },
          { label: `#${x.number}`, href: `/app/experiments/${x.id}` },
        ]}
        title={
          <>
            <span className="num font-normal text-ink-4">#{x.number}</span> {x.title}
          </>
        }
        description={x.hypothesis}
        meta={
          <>
            <ModeBadge mode={x.dataMode} />
            <StatusBadge status={x.status} />
            <Badge tone="muted">{x.channel}</Badge>
            <span>Created {relTime(x.createdAt)}</span>
          </>
        }
        actions={
          <>
            {camp?.kolId && (
              <LinkButton href={`/app/kols/${camp.kolId}/brief?experiment=${x.id}`} icon={<FileText />}>
                Creator brief
              </LinkButton>
            )}
            {operate && x.status === "proposed" && payable && next && !tooBig && <ActionButton action={launchExperimentAction.bind(null, x.id, next.tranche)} label={`Launch — ${payLabel(next.amount).replace(/^Pay/, "pay")}`} icon={<Rocket />} variant="primary" logTitle="Launch test" />}
            {operate && x.status === "running" && firstPaid && !awaitingDelivery && next?.tranche === "second" && !tooBig && <ActionButton action={launchExperimentAction.bind(null, x.id, "second")} label={`Pay the second half — ${fmtUsdc(next.amount)}`} icon={<Play />} logTitle="Second half" />}
          </>
        }
      />

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_360px]">
        <div className="min-w-0 space-y-4">
          <Card>
            <CardHeader title="Results so far" description="What was paid, and the results counted through your tracked link or code" icon={<Gauge />} action={outcome?.verdict ? <Badge tone={outcome.verdict === "SCALE" ? "good" : outcome.verdict === "STOP" || outcome.verdict === "REDUCE" ? "bad" : "neutral"}>{outcome.verdict}</Badge> : undefined} />
            <CardBody className="space-y-4">
              <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
                <Stat label="Spent" value={fmtUsdc(spent, { unit: false })} sub={`of ${fmtUsdc(x.budgetMicro, { unit: false })} USDC`} />
                <Stat label="Results" value={conv} sub={EVENT_LABEL[x.successEvent as ConversionEventType] ?? x.successEvent} />
                <Stat label="Cost per result" value={cpa != null ? fmtUsdc(cpa, { unit: false }) : "—"} sub={`stop above ${fmtUsdc(x.stopMaxCpaMicro, { unit: false })}`} tone={overStop ? "bad" : undefined} />
                <Stat label="vs target" value={`${conv}/${x.successTarget}`} sub={`${Math.round((conv / Math.max(1, x.successTarget)) * 100)}% of goal`} tone={conv >= x.successTarget ? "good" : undefined} />
              </div>
              <div>
                <div className="mb-1.5 flex justify-between text-[11.5px] text-ink-3">
                  <span>Budget used</span>
                  <span className="num">{Math.round((spent / Math.max(1, x.budgetMicro)) * 100)}%</span>
                </div>
                <Progress value={spent} max={x.budgetMicro} marker={split ? x.stopAfterSpendMicro : undefined} />
                {split && <div className="mt-1 text-[11px] text-ink-4">Marker: the first half ({fmtUsdc(x.stopAfterSpendMicro)}). The rest is paid when the work is live.</div>}
              </div>
              {funnel.length > 0 ? (
                <div className="flex flex-wrap gap-1.5">
                  {funnel.map((f) => (
                    <Badge key={f.type} tone={f.type === x.successEvent ? "info" : "neutral"}>
                      {EVENT_LABEL[f.type as ConversionEventType] ?? f.type} <span className="num">{f.n}</span>
                    </Badge>
                  ))}
                </div>
              ) : (
                <p className="text-[12px] text-ink-3">No attributed events yet — they arrive through the tracked link, the conversion webhook, or conversions you record by hand with this campaign’s referral code.</p>
              )}
              {(manual?.n ?? 0) > 0 && <p className="text-[11.5px] text-ink-3">{manual!.n} of these were recorded by hand (self-reported).</p>}
              <p className="text-[12px] text-ink-3">These are people who arrived through this test&apos;s link or code. That doesn&apos;t prove the test caused every result, and if tracking isn&apos;t connected yet, a zero doesn&apos;t mean it failed.</p>
              {camp?.destinationUrl && <LinkButton href={`/app/customer-value/${x.id}`} variant="ghost" size="sm">Inspect customer value and receipts</LinkButton>}
              {outcome?.reason && (
                <p className="rounded-[8px] border border-line bg-bg/50 px-3 py-2 text-[12.5px] text-ink-2">
                  <span className="label mr-2">Learning</span>
                  {outcome.reason}
                </p>
              )}
            </CardBody>
          </Card>

          <Card>
            <CardHeader title="What you're agreeing to" description="The work, the budget, and how it's paid" icon={<Beaker />} />
            <CardBody>
              <KeyValue
                items={[
                  { k: "What we expect", v: <span className="block max-w-xl text-left">{x.hypothesis}</span> },
                  { k: "Who it should reach", v: x.target },
                  { k: "The work", v: <span className="block max-w-xl text-left">{x.action}</span> },
                  { k: "Budget", v: <span className="num">{fmtUsdc(x.budgetMicro)}</span> },
                  { k: "How it's paid", v: split ? <span className="num">Half now ({fmtUsdc(firstEnd)}), half when the work is live ({fmtUsdc(x.budgetMicro - firstEnd)})</span> : "In one payment" },
                  { k: "How long", v: `${x.timeframeDays} days` },
                  { k: "Success means", v: `${x.successTarget} × ${EVENT_LABEL[x.successEvent as ConversionEventType] ?? x.successEvent}` },
                  { k: "Stop rule", v: <span className="num">Stop if each result costs more than {fmtUsdc(x.stopMaxCpaMicro)}</span> },
                ]}
              />
              {operate && x.status === "proposed" && txs.length === 0 && <details className="mt-4 rounded-[9px] border border-line bg-bg/30 p-4">
                <summary className="cursor-pointer text-[12.5px] font-medium text-ink">Change this test before it starts</summary>
                <div className="pt-4"><ProposalForm proposal={x} largestPaymentMicro={policy.hardCeilingMicro} /></div>
              </details>}
            </CardBody>
          </Card>

          <Card>
            <CardHeader title="Payments" description="Every payment follows your budget and spending rules and requires your approval." icon={<CreditCard />} />
            {txs.length ? (
              <Table>
                <thead>
                  <tr>
                    <th>Rail</th>
                    <th className="text-right">Amount</th>
                    <th>State</th>
                    <th>Reference</th>
                    <th>When</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {txs.map((t) => (
                    <tr key={t.id}>
                      <td className="whitespace-nowrap">{RAIL[t.rail] ?? t.rail}</td>
                      <td className="num text-right">{fmtUsdc(t.amountMicro)}</td>
                      <td>
                        <span className="flex items-center gap-1">
                          <TxStateBadge state={t.state} />
                          {t.dataMode !== t.state && <ModeBadge mode={t.dataMode} />}
                          <ChainCheckBadge check={t.chainCheck} />
                        </span>
                      </td>
                      <td className="text-[11.5px]">
                        {t.txHash ? (
                          <ExternalLink href={t.explorerUrl ?? txExplorerUrl(t.chain, t.txHash)} className="num">
                            {shortHash(t.txHash, 4)}
                          </ExternalLink>
                        ) : t.error ? (
                          <span className="block max-w-[200px] truncate text-critical" title={t.error}>
                            {t.error}
                          </span>
                        ) : (
                          <span className="text-ink-4">—</span>
                        )}
                      </td>
                      <td className="whitespace-nowrap text-ink-3">{relTime(t.createdAt)}</td>
                      <td className="text-right">
                        <Link href={`/app/receipts/${t.decisionId}`} className="text-[11.5px] text-ink-3 hover:text-ink">
                          Receipt →
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            ) : (
              <CardBody className="text-[12.5px] text-ink-3">{x.status === "proposed" ? (split ? "No payments yet. Launching pays the first half." : "No payments yet. Launching pays the test in one payment.") : "No payments for this test yet."}</CardBody>
            )}
          </Card>

          {ev.length > 0 && (
            <Card>
              <CardHeader title="Why we suggested this test" description={`${ev.length} source${ev.length === 1 ? "" : "s"}`} icon={<Search />} />
              <CardBody>
                <EvidenceList items={ev} />
              </CardBody>
            </Card>
          )}
        </div>

        <div className="space-y-4">
          <Card>
            <CardHeader title="Measure this result" description={`Success is ${x.successTarget} ${EVENT_LABEL[x.successEvent as ConversionEventType] ?? x.successEvent}${x.successTarget === 1 ? "" : "s"}`} icon={<Gauge />} action={(webhook?.n ?? 0) > 0 ? <Badge tone="good">First-party events</Badge> : (manual?.n ?? 0) > 0 ? <Badge tone="warn">Self-reported</Badge> : <Badge tone="muted">Not observed yet</Badge>} />
            <CardBody className="space-y-3 text-[12.5px] text-ink-2">
              {(webhook?.n ?? 0) > 0 ? <p>{webhook!.n} attributed {EVENT_LABEL[x.successEvent as ConversionEventType] ?? x.successEvent} event{webhook!.n === 1 ? "" : "s"} arrived through your signed first-party webhook.</p>
                : (manual?.n ?? 0) > 0 ? <p>{manual!.n} outcome{manual!.n === 1 ? " was" : "s were"} entered by a team member. These are useful notes, but remain self-reported.</p>
                  : workspaceWebhook ? <p>Your workspace received a signed event {relTime(workspaceWebhook.at)}, but none of this experiment&apos;s success events have been attributed yet. Confirm your site sends this campaign&apos;s referral code.</p>
                    : <p>No first-party outcome event has reached this workspace yet. Tracked visits alone cannot confirm a signup, booking or purchase.</p>}
              {testCurl && <details className="rounded-[8px] border border-line bg-bg/40 p-3">
                <summary className="cursor-pointer font-medium text-ink">Check the signed event connection without changing results</summary>
                <p className="mt-2 text-[11.5px] text-ink-3">Run this from your backend with the signing secret shown in Integrations. A successful dry run checks the signature, payload and referral code; it records no conversion. Your site must later send real events without <code className="num">dryRun</code>.</p>
                <div className="mt-2 flex justify-end"><CopyButton value={testCurl} label="Copy test command" /></div>
                <pre className="num mt-2 overflow-x-auto text-[11px] leading-relaxed text-ink-2">{testCurl}</pre>
              </details>}
              <LinkButton href="/app/integrations#events" variant="outline" size="sm" icon={<ArrowRight />}>Set up outcome tracking</LinkButton>
            </CardBody>
          </Card>
          <Card>
            <CardHeader title="Attribution" description="How conversions are tied back to this experiment" icon={<Link2 />} />
            {camp ? (
              <>
                <CardBody className="space-y-4">
                  <KeyValue
                    items={[
                      { k: "Referral code", v: <span className="num">{camp.referralCode}</span> },
                      { k: "utm_source", v: <span className="num">{camp.utmSource}</span> },
                      { k: "utm_medium", v: <span className="num">{camp.utmMedium}</span> },
                      { k: "utm_campaign", v: <span className="num">{camp.utmCampaign}</span> },
                      { k: "Campaign ID", v: <span className="num text-[11.5px]">{camp.id.slice(0, 8)}</span> },
                      { k: "Experiment ID", v: <span className="num text-[11.5px]">{x.id.slice(0, 8)}</span> },
                    ]}
                  />
                  {camp.destinationUrl ? (
                    <div>
                      <div className="label mb-1.5">Tracked short link · records a visit</div>
                      <CopyField value={`${origin}/r/${camp.referralCode}`} />
                    </div>
                  ) : (
                    <p className="rounded-[8px] border border-line bg-bg/40 px-3 py-2 text-[12px] text-ink-2">
                      No website yet, so there&apos;s no tracked link. Ask customers to mention code <span className="num text-ink">{camp.referralCode}</span> and record them below.{" "}
                      <Link href="/app/settings" className="underline">
                        Add a website
                      </Link>{" "}
                      for future campaigns.
                    </p>
                  )}
                  {link && (
                    <div>
                      <div className="label mb-1.5">Destination with UTM</div>
                      <CopyField value={link} />
                    </div>
                  )}
                </CardBody>
                {camp.kolId && (
                  <CardFooter>
                    <span>Creator campaign</span>
                    <Link href={`/app/kols/${camp.kolId}`} className="inline-flex items-center gap-1 hover:text-ink">
                      Creator <ArrowRight className="size-3" />
                    </Link>
                  </CardFooter>
                )}
              </>
            ) : (
              <CardBody className="text-[12.5px] text-ink-3">No tracked link yet. One is made, with a code people can quote, when the test launches.</CardBody>
            )}
          </Card>

          {camp && operate && (
            <Card>
              <CardHeader title="Record conversions by hand" description="No webhook? Log orders, bookings or signups that came from this campaign — for example customers who quoted the referral code." icon={<ClipboardPen />} />
              <CardBody>
                <ManualConversionForm experimentId={x.id} defaultEvent={x.successEvent} events={CONVERSION_EVENTS.filter((e) => e !== "visit").map((e) => ({ value: e, label: EVENT_LABEL[e] }))} />
              </CardBody>
            </Card>
          )}

          <Card>
            <CardHeader title="Review and launch" icon={<Rocket />} />
            <CardBody className="space-y-3">
              {tooBig && next && !["succeeded", "failed", "stopped"].includes(x.status) && (
                <Callout tone="warn" title="This payment is bigger than your largest single payment">
                  It would be {fmtUsdc(next.amount)}, and your largest single payment is {fmtUsdc(policy.hardCeilingMicro)}. A test pays at most twice, so{" "}
                  {can(role, "manage_policy") ? <Link href="/app/settings#budget" className="underline">raise the largest single payment</Link> : "ask an owner or admin to raise the largest single payment"} or lower this test&apos;s budget.
                </Callout>
              )}
              {!operate ? (
                <p className="text-[12.5px] text-ink-3">Viewers can’t launch tests.</p>
              ) : ["succeeded", "failed", "stopped"].includes(x.status) ? (
                <p className="text-[12.5px] text-ink-3">This test is {x.status}.{outcome?.reason ? ` ${outcome.reason}.` : ""}</p>
              ) : (
                <>
                  {payable && (
                    <div className="rounded-[8px] border border-line px-3 py-2 text-[12px] text-ink-2">
                      Pays <span className="text-ink">{kol ? `@${kol.handle}` : x.recipientLabel || "recipient"}</span> · <span className="num">{shortHash(recipient!)}</span>
                      {!kol && can(role, "manage_wallet") && (
                        <details className="mt-2">
                          <summary className="cursor-pointer text-[11.5px] text-ink-3 hover:text-ink">Change recipient</summary>
                          <div className="pt-2">
                            <RecipientForm experimentId={x.id} address={x.recipientAddress} label={x.recipientLabel} />
                          </div>
                        </details>
                      )}
                    </div>
                  )}
                  {x.status === "awaiting_approval" && (
                    <p className="text-[12.5px] text-ink-2">
                      The first payment is waiting for your OK in{" "}
                      <Link href="/app/approvals" className="text-ink underline">
                        Approvals
                      </Link>
                      .
                    </p>
                  )}
                  {committedMicro > 0 && (
                    <div className="text-[11.5px] text-ink-3">
                      Paid or waiting for your OK: <span className="num text-ink-2">{fmtUsdc(committedMicro)}</span> of <span className="num">{fmtUsdc(x.budgetMicro)}</span>
                    </div>
                  )}
                  {x.status === "proposed" && payable && next && !tooBig && (
                    <ActionButton action={launchExperimentAction.bind(null, x.id, next.tranche)} label={`Launch — ${payLabel(next.amount).replace(/^Pay/, "pay")}`} icon={<Rocket />} variant="primary" logTitle="Launch test" className="w-full" />
                  )}
                  {x.status === "running" && payable && next && awaitingDelivery && (
                    <p className="rounded-[8px] border border-line bg-bg/50 px-3 py-2 text-[12.5px] text-ink-2">
                      The second half ({fmtUsdc(x.budgetMicro - committedMicro)}) is paid when the work is live. Add the link to the finished work under <span className="text-ink">Is the work live?</span> to pay it.
                    </p>
                  )}
                  {x.status === "running" && payable && next && !awaitingDelivery && !tooBig && (
                    <ActionButton
                      action={launchExperimentAction.bind(null, x.id, next.tranche)}
                      label={next.tranche === "first" ? (firstPaid ? `Pay the rest of the first half — ${fmtUsdc(next.amount)}` : payLabel(next.amount)) : `Pay the second half — ${fmtUsdc(next.amount)}`}
                      icon={next.tranche === "first" ? <Rocket /> : <Play />}
                      logTitle={next.tranche === "first" ? "Pay test" : "Second half"}
                      className="w-full"
                    />
                  )}
                  {(x.status === "proposed" || (x.status === "running" && !firstPaid)) && !payable && next && (
                    kol ? (
                      <p className="text-[12.5px] text-ink-2">
                        To pay @{kol.handle}, add their USDC payout address on{" "}
                        <Link href={`/app/kols/${kol.id}`} className="text-ink underline">
                          their creator page
                        </Link>
                        . Ask them for it when you make contact.
                      </p>
                    ) : (
                      <RecipientForm experimentId={x.id} address={x.recipientAddress} label={x.recipientLabel} disabled={!can(role, "manage_wallet")} />
                    )
                  )}
                  {x.status === "proposed" && (
                    <ActionButton action={startExperimentAction.bind(null, x.id)} label="Run it myself — no payment" icon={<Hand />} logTitle="Start experiment" className="w-full" />
                  )}
                  <ActionButton action={stopExperimentAction.bind(null, x.id)} label="Stop this test" icon={<CircleStop />} variant="ghost" confirm="Stop this test? Any payment still waiting for your OK is cancelled." className="w-full" />
                </>
              )}
              <p className="text-[11.5px] leading-relaxed text-ink-3">
                We ask you before every payment to a person. {split ? `Half (${fmtUsdc(firstEnd)}) is paid at launch and the rest when the work is live.` : "It's paid in one payment at launch."} No single payment can be more than your largest single payment of {fmtUsdc(policy.hardCeilingMicro)}. Running it yourself costs nothing: share the tracked link and record results here.
              </p>
            </CardBody>
          </Card>

          {(delivery || (x.status === "running" && firstPaid)) && (
            <Card>
              <CardHeader title="Is the work live?" description={split ? "The second half is paid once the finished work is live" : "Where the finished work lives"} icon={<PackageCheck />} action={delivery ? <Badge tone="good">Link added</Badge> : <Badge tone="warn">Waiting</Badge>} />
              <CardBody className="space-y-3">
                {delivery ? (
                  <>
                    <a href={delivery.url} target="_blank" rel="noreferrer" className="flex items-center gap-1 break-all text-[12.5px] text-s1 hover:underline">
                      {delivery.url} <ArrowUpRight className="size-3 shrink-0" />
                    </a>
                    {delivery.note && <p className="text-[12px] text-ink-2">{delivery.note}</p>}
                    <KeyValue
                      items={[
                        { k: "Recorded", v: `${relTime(new Date(delivery.recordedAt))}${delivery.recordedBy ? ` by ${delivery.recordedBy}` : ""}` },
                        { k: "Tracked visits since the first payment", v: <span className="num">{delivery.visits}</span> },
                        { k: EVENT_LABEL[x.successEvent as ConversionEventType] ?? x.successEvent, v: <span className="num">{delivery.conversions}</span> },
                      ]}
                    />
                    {delivery.visits === 0 && <p className="text-[11.5px] text-ink-3">No tracked visits yet. Check the post includes the tracked link before paying the second half.</p>}
                    {operate && x.status === "running" && (
                      <details>
                        <summary className="cursor-pointer text-[11.5px] text-ink-3 hover:text-ink">Change the link</summary>
                        <div className="pt-2">
                          <DeliveryForm experimentId={x.id} url={x.deliveryUrl} note={x.deliveryNote} />
                        </div>
                      </details>
                    )}
                  </>
                ) : operate ? (
                  <DeliveryForm experimentId={x.id} url={null} note={null} />
                ) : (
                  <p className="text-[12.5px] text-ink-3">Waiting for someone to add the link to the finished work.</p>
                )}
              </CardBody>
            </Card>
          )}
        </div>
      </div>
    </div>
  );
}
