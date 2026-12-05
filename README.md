# GrowTendril

**An AI growth agent for small businesses, with every payment and spending rule enforced by smart contracts on Celo.**

[![CI](https://github.com/drained69/growtendril-celo/actions/workflows/ci.yml/badge.svg)](https://github.com/drained69/growtendril-celo/actions/workflows/ci.yml)
![Network](https://img.shields.io/badge/network-Celo%20mainnet-FCFF52)
![Solidity](https://img.shields.io/badge/solidity-0.8.30-363636)
![Node.js](https://img.shields.io/badge/node-22%20LTS-339933)

**Live app:** [celo.growtendril.xyz](https://celo.growtendril.xyz) · **Agent identity:** [agent-registration.json](https://celo.growtendril.xyz/.well-known/agent-registration.json) · **Contracts:** [GrowthFactory on Celoscan](https://celoscan.io/address/0x22d56660f4b1251012f985c38fef07996175f3b1)

**Walkthrough with screenshots and real mainnet transactions:** [docs/celo/WALKTHROUGH.md](docs/celo/WALKTHROUGH.md)

GrowTendril finds customers and creators for a small business. It suggests small paid tests, pays people only under the owner's rules, measures what happened and moves budget toward what worked.

Each business gets its own workspace contract on Celo mainnet. The contract holds the business's USDC and USD₮, its spending limits, its missions and experiments, and its kill switch. The agent can propose payments and carry out approved ones. It can't pay a person without the owner's approval, go over a limit or withdraw funds, even if its key is stolen.

A business can also run an **open reward campaign**: it sets a fixed reward aside in the CampaignEscrow contract, anyone with the link joins and does the task, GrowTendril checks each claim, and every approved reward waits 3 days so the owner can object before it's paid.

### Quick tour for reviewers

**Who holds the keys**

| Key | Can | Can't |
|---|---|---|
| Business owner's wallet | Own its workspace contract: approve payments to people, change limits, freeze, remove the agent, withdraw. Fund open campaigns, object to any reward during its 3-day hold, remove the agent from a campaign, take back unused money | Touch another business's workspace or campaign |
| Agent key (server) | Propose payments inside the rules, carry out approved ones, write results to the ledger. In open campaigns that name it: approve rewards at the fixed amount and relay payouts | Approve its own payments, pay a person without approval, exceed a limit, withdraw. Skip a campaign's 3-day hold, approve someone the owner objected to, or touch a workspace contract or the owner's wallet |
| Deployer | Nothing after deployment. There is no admin, owner, upgrade or pause key | — |

**Where to look**

| What | Code |
|---|---|
| Spending rules and human approval | [`propose`](contracts/src/protocol/GrowthWorkspace.sol#L219) · [`_needsHuman`](contracts/src/protocol/GrowthWorkspace.sol#L256) · [`approve`](contracts/src/protocol/GrowthWorkspace.sol#L267) |
| Local-currency payout with an enforced minimum | [`executeCorridor`](contracts/src/protocol/GrowthWorkspace.sol#L336) · [`validateCorridorQuote`](src/server/integrations/celo/textile.ts#L47) · [`viaWorkspace`](src/server/domain/agent/corridor-payout.ts#L131) |
| Owner exit, even while frozen | [`withdraw`](contracts/src/protocol/GrowthWorkspace.sol#L355) |
| Tamper-evident record of results | [`commitCheckpoint`](contracts/src/protocol/GrowthLedger.sol#L38) · [`verifyRecord`](contracts/src/protocol/GrowthLedger.sol#L64) |
| Server checks before the owner signs | [`ensureVaultIntent`](src/server/integrations/celo/protocol.ts#L132) · [`vaultTermsProblem`](src/server/integrations/celo/protocol.ts#L177) |
| Self-gated paid research | [`selfIdentityGate`](services/signals-api/identity.ts#L21) |
| Attribution tag on every agent transaction | [`attributionSuffix`](src/server/integrations/celo/client.ts#L8) |
| ERC-8004 registration | [`celo-register.ts`](scripts/celo-register.ts#L24) |
| Owner wallet actions in the app | [`workspace-contract.tsx`](src/components/features/wallet/workspace-contract.tsx#L31) |
| Open campaigns: agent approval, 3-day objection, owner exit | [`queueReward`](contracts/src/CampaignEscrow.sol#L106) · [`object`](contracts/src/CampaignEscrow.sol#L124) · [`setAgent`](contracts/src/CampaignEscrow.sol#L96) · [`refundUnused`](contracts/src/CampaignEscrow.sol#L147) |
| Open campaigns: checks before money moves | [`checkCampaignContract`](src/components/features/campaigns/open-chain.tsx#L20) (browser) · [`confirmOpenFunding`](src/server/domain/growth/open-campaigns.ts#L176) · [`decideClaim`](src/server/domain/growth/open-claim-check.ts#L33) · [`openEscrowTick`](src/server/jobs/open-campaigns.ts#L41) |

**How to check it**

- **Contract tests**, including 16 invariant fuzz rules that treat the agent's key as stolen: [`Invariants.t.sol`](contracts/test/Invariants.t.sol). Run `cd contracts && forge test`.
- **The app against the real contracts** on a private Celo mainnet fork, in 22 checks: [`celo-e2e.ts`](scripts/celo-e2e.ts). Run `npm run celo:e2e`.
- **Deployed source** is verified on Sourcify. The [deployment record](contracts/deployments/celo-mainnet.json) has every transaction hash and a fingerprint of the deployed source.
- **CI** runs the type check, app tests, production build and contract tests on every push.

---

## Contents

1. [Overview](#overview)
2. [Features](#features)
3. [How it works](#how-it-works)
4. [Architecture](#architecture)
5. [Smart contracts](#smart-contracts)
6. [Celo integrations](#celo-integrations)
7. [Payment flows](#payment-flows)
8. [Technology and tools](#technology-and-tools)
9. [Repository structure](#repository-structure)
10. [Getting started](#getting-started)
11. [Configuration](#configuration)
12. [Scripts](#scripts)
13. [Testing](#testing)
14. [Deployment](#deployment)
15. [Security](#security)
16. [Project status](#project-status)
17. [Built for Celo](#built-for-celo)
18. [Documentation](#documentation)
19. [Contributing](#contributing)
20. [License](#license)
21. [Acknowledgements](#acknowledgements)

---

## Overview

Small businesses need growth, but most can't afford a growth team, and few would trust an AI with their money. GrowTendril splits the work into two parts:

| Layer | Who controls it | What happens there |
|---|---|---|
| **Offchain** | The agent | Research, scoring, planning, outreach, measurement and learning |
| **Onchain** | The business | Funds, limits, approvals, payments and the public record of results |

The agent is treated as an untrusted operator. Its key could be stolen, its model could be wrong, and its sources could be manipulated. So every rule that protects the business's money is enforced by the workspace contract, not by the app. Nobody, including GrowTendril, can change those rules on the business's behalf.

## Features

| Feature | Description |
|---|---|
| **Demand discovery** | Searches public sources (X, Bluesky, Reddit, YouTube, RSS, Hacker News and GitHub) for buying intent, then scores prospective customers and creators. |
| **Growth plans** | Turns a goal and a monthly budget into small tests, each with a clear measure of success. |
| **Open reward campaigns** | A fixed reward for anyone with the link who does a task, such as posting with their personal code. The money is set aside in CampaignEscrow first; GrowTendril checks each claim, and the owner can object to any reward for 3 days before it's paid. |
| **Contests** | The same open campaign, but the best posts win. After entries close, an AI judge scores every post against a published rubric, close calls are compared head to head, and the top entries win. The AI only gives scores: who wins follows fixed rules, and the contract limits what can be paid. |
| **Invite-only creator campaigns** | Prefunded creator rewards held in an escrow contract, with a review window, a refund hold and a dispute path. |
| **Owner approvals** | Payments to people wait in **Approvals**. The owner checks the amount and recipient, then signs with their own wallet. |
| **Stablecoin payouts** | Pays in USDC or USD₮ on Celo, or in the recipient's local currency (cNGN, IDRX, wARS, wBRL, wMXN or wCOP) through Textile FX. Textile runs live corridors on Celo for cNGN, IDRX, wARS and wBRL; wMXN and wCOP pay out whenever a Textile maker quotes them. |
| **Paid research** | The agent buys company and market research per request over x402, paid in Celo USDC. |
| **Research API** | An optional paid API (`services/signals-api`) sells the same research to other agents over x402, and only to Self-verified agents. |
| **Outcome measurement** | Tracks cohorts, activation, revenue, customer acquisition cost, lifetime value and payback for each experiment, using signed conversion events. |
| **Decision receipts** | Every agent decision gets a hashed receipt. Receipts are committed to a public onchain ledger that anyone can verify. |
| **Learning loop** | After each cycle the agent moves unspent budget toward the experiments that worked, within the onchain limits. |
| **Agent wallets** | An optional passkey-owned Altana smart wallet, with a capped, expiring session key for the agent. |
| **Team and alerts** | Owner, admin, member and viewer roles in the app, email notifications and a daily brief. |
| **Kill switch** | The owner can freeze spending, remove the agent or withdraw all unreserved funds at any time. |

## How it works

1. **Discover and plan.** The agent researches demand, scores customers and creators, and drafts an experiment inside a mission budget.
2. **Propose onchain.** The agent proposes the payment to the workspace contract. The contract refuses anything over the hard ceiling or the mission or experiment budget, decides from the per-transaction limit, daily limit and category budget whether a human must approve, and reserves the funds.
3. **Approve.** A payment to a person always needs approval from someone other than the agent, signed in that person's own wallet. Small payments to services the owner has approved can run on their own, within the owner's limits.
4. **Pay.** The agent carries out the approved payment in USDC or USD₮. For a local-currency payout, the contract converts USD₮ through Textile FX and delivers the result in one atomic transaction. The app marks a payment settled only after Celo shows the exact transfer.
5. **Record and learn.** Outcomes and decision receipts are committed to the ledger contract, and the agent moves budget toward what worked.

```mermaid
sequenceDiagram
  participant Agent as Agent (server)
  participant WS as GrowthWorkspace
  participant Owner as Owner wallet
  participant Person as Recipient
  participant Ledger as GrowthLedger
  Agent->>WS: propose(payment) — limits checked, funds reserved
  WS-->>Agent: Pending (needs a human)
  Owner->>WS: approve(id)
  Agent->>WS: execute(id)
  WS->>Person: USDC transfer
  Agent->>Agent: confirm the exact transfer on Celo, mark settled
  Agent->>Ledger: commitCheckpoint / recordOutcomes
```

## Architecture

```mermaid
flowchart LR
  Owner["Business owner<br/>own wallet"]

  subgraph App["GrowTendril app (Next.js)"]
    Web["Web UI, server actions and API"]
    Worker["Agent worker"]
  end

  subgraph Celo["Celo mainnet"]
    Factory["GrowthFactory"]
    WS["GrowthWorkspace<br/>one per business"]
    Ledger["GrowthLedger"]
    Escrow["OutcomeRewardsEscrow"]
    Campaign["CampaignEscrow"]
    Textile["Textile FX reactor"]
    Registry["ERC-8004 identity registry"]
  end

  DB[("PostgreSQL")]
  LLM["Gemini or Claude"]
  Sources["Public sources<br/>X, Bluesky, Reddit, YouTube,<br/>RSS, Hacker News, GitHub"]
  Signals["Research API<br/>x402 and Self"]
  Facilitator["Celo x402 facilitator"]

  Owner --> Web
  Owner -->|"approve, freeze, withdraw"| WS
  Web --- DB
  Worker --- DB
  Worker -->|planning and writing| LLM
  Worker -->|research| Sources
  Worker -->|"paid research (x402)"| Signals
  Signals --> Facilitator
  Worker -->|"tagged transactions"| WS
  Worker --> Ledger
  Factory -->|creates| WS
  WS -->|"USD₮ to local currency"| Textile
  Owner -->|fund invite-only campaigns| Escrow
  Owner -->|"fund open campaigns, object"| Campaign
  Worker -->|approve rewards within the terms| Campaign
```

| Component | Description |
|---|---|
| **Web app** | Next.js App Router application: marketing site, sign-in, the workspace UI under `/app`, billing, campaign join pages, a creator portal and the API. |
| **Agent worker** | Runs scheduled agent cycles (hourly, every 6 hours or daily) in the same Node.js process as the web app. Jobs are deduplicated by time bucket, so several workers never repeat work. |
| **Database** | PostgreSQL through Drizzle ORM. It stores accounts, research, plans, approvals and the payment state machine. Without `DATABASE_URL`, a local PGlite database opens in `.data/`. |
| **Agent wallet** | One server key (`CELO_AGENT_PRIVATE_KEY`). On each workspace contract it holds only the operator role. Its own wallet, used to buy research and hold the agent's identity, is bound to one workspace with `CELO_AGENT_PROJECT_ID`. Browsers and language models never see it. |
| **Research API** | An optional Express service (`services/signals-api`) that sells research over x402 and accepts only Self-verified agents. |
| **Contracts** | Five immutable Solidity contracts on Celo mainnet. See [Smart contracts](#smart-contracts). |

---

## Smart contracts

Source: [`contracts/src`](contracts/src). Built with Foundry, Solidity 0.8.30, optimizer on with 200 runs, EVM version `cancun`. The contracts have no external dependencies.

The contracts are immutable. There is no admin key, upgrade path, pause key or protocol fee, and the workspace contract can't sign messages for itself (no ERC-1271).

### Deployed contracts (Celo mainnet, chain ID 42220)

The first four were deployed on November 25, 2026 at 21:04 UTC, and CampaignEscrow on November 27, 2026 at 17:53 UTC. All five are source-verified on [Sourcify](https://sourcify.dev), and each deployment transaction carries the Celo attribution tag.

| Contract | Address | Deployment |
|---|---|---|
| **GrowthFactory** | [`0x22d56660f4b1251012f985c38fef07996175f3b1`](https://celoscan.io/address/0x22d56660f4b1251012f985c38fef07996175f3b1) | [Transaction](https://celoscan.io/tx/0xac1c864b12dcb863b9b57b4db13bb3b387c7bfd2e9f0854cfa4934592a17b2e8), block 83,739,891 |
| **GrowthWorkspace** (template behind every workspace) | [`0x5F7E160E292E9Dd0077D9dc6B84Bbcc404F5fb1C`](https://celoscan.io/address/0x5F7E160E292E9Dd0077D9dc6B84Bbcc404F5fb1C) | Created by the factory's constructor in the same transaction |
| **GrowthLedger** | [`0x41289019c57389874ee81600c605bdfea671ee5e`](https://celoscan.io/address/0x41289019c57389874ee81600c605bdfea671ee5e) | [Transaction](https://celoscan.io/tx/0xe149664a6d0042972ab4e9d28c2afa0cd1827abc866d1b87842e9bb1bdfec806), block 83,739,895 |
| **OutcomeRewardsEscrow** | [`0x3157ed9d980dd30f419419145c1fcb481789fe15`](https://celoscan.io/address/0x3157ed9d980dd30f419419145c1fcb481789fe15) | [Transaction](https://celoscan.io/tx/0x0ce72401a474a6a8abea18126ff8211796237e72be7e40b523711f3d11f59465), block 83,739,885 |
| **CampaignEscrow** | [`0xfbb1299540df7781a58563555c6429392de4859f`](https://celoscan.io/address/0xfbb1299540df7781a58563555c6429392de4859f) | [Transaction](https://celoscan.io/tx/0x92e7407bf25be1b6941185582dfbc4108160701785b855bbfab62e74c1a9c058), block 83,901,263 |

The full record, with the deployer, compiler settings and a fingerprint of the deployed source, is in [`contracts/deployments/celo-mainnet.json`](contracts/deployments/celo-mainnet.json).

**Constructor configuration** (read back from the chain after deployment):

| Contract | Constructor arguments |
|---|---|
| GrowthFactory | USDC, USD₮, the Textile FX reactor, and the six payout tokens listed under [External contracts](#external-contracts) |
| GrowthLedger | GrowthFactory `0x22d5…f3b1` |
| OutcomeRewardsEscrow | USDC and a refund hold of `259200` seconds (72 hours) |
| CampaignEscrow | USDC and a hold of `259200` seconds (72 hours) |

### Contract overview

| Contract | Role |
|---|---|
| [`GrowthFactory`](contracts/src/protocol/GrowthFactory.sol) | Creates one isolated workspace per business, at an address derived from the owner's address. It has no owner and can't touch funds. |
| [`GrowthWorkspace`](contracts/src/protocol/GrowthWorkspace.sol) | One business's treasury and rules: team roles, spending policy, missions, experiments, payees, payment intents, payouts and the kill switch. |
| [`GrowthLedger`](contracts/src/protocol/GrowthLedger.sol) | A public, hash-chained record of what the agent saw, decided, measured and learned, plus cumulative experiment outcomes. |
| [`OutcomeRewardsEscrow`](contracts/src/OutcomeRewardsEscrow.sol) | Prefunded creator rewards with immutable terms, a review window, a refund hold, a single dispute and an arbiter timeout. |
| [`CampaignEscrow`](contracts/src/CampaignEscrow.sol) | Prefunded open campaigns. The owner may name an agent that approves rewards within the fixed terms; every reward waits a 72-hour hold during which the owner can object. |

### GrowthFactory

Each workspace is an [EIP-1167](https://eips.ethereum.org/EIPS/eip-1167) minimal proxy of the `GrowthWorkspace` template, created with `CREATE2`. The salt is `keccak256(abi.encode(owner, ref))`, so only the owner can create their workspace at that address, and nobody can take it first.

| Function | Who can call | What it does |
|---|---|---|
| `createWorkspace(ref, operator, policy)` | Anyone (the caller becomes the owner) | Creates and initializes a workspace, grants the operator role and sets the first policy |
| `addressOf(owner, ref)` | View | Predicts a workspace's address before it exists |
| `isWorkspace(address)` | View | True only for workspaces this factory created |
| `isPayoutToken(address)` | View | True for the six allowed local-currency payout tokens |

Event: `WorkspaceCreated(workspace, owner, ref, operator)`.

### GrowthWorkspace

**Roles.** Roles are a bitmask. The owner implicitly holds every role.

| Role | Value | Can | Can't |
|---|---|---|---|
| Owner | — | Everything, including withdrawing unreserved funds even while frozen, and transferring ownership in two steps | Touch another business's workspace |
| Admin | `1` | Set policy, manage approvers and operators, open and update missions, stop experiments, approve services, freeze and unfreeze, approve and reject payments | Withdraw, or manage other admins |
| Approver | `2` | Approve or reject payments, freeze | Change policy or unfreeze |
| Operator (the agent) | `4` | Propose payments, open experiments within a mission budget, add new payees, move budget between experiments within limits, carry out approved payments, write to the ledger | Approve its own proposals, withdraw, change policy or roles, overwrite a payee, pay a person without approval, exceed any limit |

**Spending policy.**

| Field | Meaning |
|---|---|
| `autonomyEnabled` | Whether any payment can run without a human |
| `maxTransaction` | Largest payment that can run without a human |
| `dailySpend` | Total that can run without a human per UTC day |
| `hardCeiling` | Largest single payment, approved or not |
| `autonomousCategories` | Bitmask of categories allowed to run on their own |
| `approvalCategories` | Bitmask of categories that always need a human |

Amounts use 6 decimals, the same as USDC and USD₮. The seven spending categories are `research`, `services`, `kol`, `bounty`, `content`, `community` and `treasury`.

**When a human must approve.** A payment runs on its own only if autonomy is on, it pays an approved service rather than a person, it is not a currency conversion, its category doesn't require approval, and it fits within the per-transaction limit, the daily limit and the category budget. Every other payment waits for a human.

**Payment lifecycle.**

```mermaid
stateDiagram-v2
  [*] --> Pending: propose (needs a human)
  [*] --> Approved: propose (within autonomous limits)
  Pending --> Approved: approve (not the proposer)
  Pending --> Rejected: reject / rejectMany
  Approved --> Rejected: reject / rejectMany
  Pending --> Cancelled: cancelExpired
  Approved --> Cancelled: cancelExpired
  Approved --> Executed: execute / executeCorridor
  Executed --> [*]
  Rejected --> [*]
  Cancelled --> [*]
```

A payment intent lives for at most 30 days. Rejecting or cancelling it releases its reserved funds and budget.

**Functions.**

| Area | Functions |
|---|---|
| Team | `setRole`, `offerOwnership`, `acceptOwnership`, `hasRole` |
| Policy and kill switch | `setPolicy`, `setFrozen`, `setService` |
| Payees | `registerPayee` (adding a payee starts a 24-hour hold before the same person can approve a payment to it) |
| Missions | `openMission` (with per-category budgets), `updateMission` (can't go below current commitments) |
| Experiments | `openExperiment`, `stopExperiment` (returns unspent budget to the mission), `reallocate` (large moves need an admin) |
| Payments | `propose`, `approve`, `reject`, `rejectMany`, `cancelExpired`, `execute`, `executeCorridor`, `intentOf` |
| Exit | `withdraw` (owner only; works while frozen; can't touch reserved funds) |

**Local-currency payouts.** `executeCorridor` approves exactly the approved USD₮ to the Textile FX reactor, runs the quoted swap, resets the allowance to zero and delivers the local stablecoin to the recipient. The transaction reverts if it spends more USD₮ than approved or delivers less than the approved minimum.

**Events:** `RoleSet`, `OwnershipOffered`, `OwnershipAccepted`, `PolicySet`, `FrozenSet`, `ServiceSet`, `PayeeRegistered`, `MissionOpened`, `MissionUpdated`, `ExperimentOpened`, `ExperimentStopped`, `BudgetReallocated`, `IntentProposed`, `IntentApproved`, `IntentClosed`, `IntentExecuted` and `Withdrawn`.

### GrowthLedger

AI output and web research stay offchain. Their results are committed to the ledger as Merkle roots in a hash chain, so a stored record can't later be changed, reordered or removed without detection. Only a workspace's owner, admins and operator can write to it.

| Function | What it does |
|---|---|
| `commitCheckpoint(workspace, root, records, expectedHead)` | Adds a checkpoint. The new head is `keccak256(abi.encode(previousHead, workspace, number, root, records))`. Passing `expectedHead` stops two writers from forking the chain. |
| `recordOutcomes(workspace, experimentId, totals, evidenceRoot)` | Records cumulative customers, activations, paying customers, revenue and refunds. Totals can only rise, and must stay consistent. |
| `recordLearning(workspace, missionId, findingsRoot, verdict)` | Records what a mission taught the agent. |
| `verifyRecord(workspace, number, leaf, proof)` | Lets anyone prove that a receipt, signal or decision belongs to a committed checkpoint. Leaves are hashed once more, so an internal tree node can't pass as a record. |

Events: `CheckpointCommitted`, `OutcomesRecorded` and `LearningRecorded`.

### OutcomeRewardsEscrow

A business prefunds a creator campaign in USDC. Its terms can't be changed after funding, and recipients can't be edited. Whether a creator's work met the bar remains the business's call, but the escrow limits what the business can do with that call.

**Reward formula:** `base + qualityBonus × quality / 100 + outcomeBonus × outcomes`, where `quality` is 0–100 and `outcomes` is capped by the campaign's `outcomeCap` (at most 100). A campaign has up to 1,000 slots and must be funded for the maximum payout of every slot.

| Constant | Value | Purpose |
|---|---|---|
| `refundHold` | 72 hours | Time between queueing a reward and claiming it, so merchant refunds can be applied |
| `REVIEW_WINDOW` | 7 days | Period after the deadline when the owner queues rewards |
| `DISPUTE_TIMEOUT` | 14 days | After this, a disputed reward resolves for the recipient if the arbiter stays silent |
| `MIN_DISPUTE_TIME` | 1 day | A recipient always has at least this long to dispute a cut |
| `MAX_CAMPAIGN_LENGTH` | 365 days | Furthest a deadline can be set |

| Function | Who can call | What it does |
|---|---|---|
| `createCampaign` | Funder | Creates and funds a campaign. The campaign ID is derived from the funder's address. |
| `queueReward` | Campaign owner | Queues one reward per recipient during the review window |
| `reduceOutcomes` | Campaign owner | Lowers outcomes after a merchant refund. Allowed only before any dispute, and only while the recipient still has a day to dispute. Base and quality payments stay protected. |
| `dispute` | Owner or recipient | Raises the reward's single dispute before it becomes claimable |
| `resolve` | Arbiter | Releases or denies a disputed reward. A denial frees the slot. |
| `claim` | Anyone | Pays the bound recipient once the hold has passed and any dispute is resolved or timed out |
| `refundUnused` | Campaign owner | Returns unused funds after the review window closes |
| `campaignKey` | View | Computes a campaign ID from a funder and salt |

Events: `CampaignFunded`, `RewardQueued`, `OutcomesReduced`, `RewardDisputed`, `DisputeResolved`, `RewardPaid` and `UnusedRefunded`.

### CampaignEscrow

Holds the money for open reward campaigns. The business sets the whole amount aside before anyone joins, and fixes the terms: the reward formula, the number of spots, the deadline and a hash of the plain-language terms people sign. It may name an agent (GrowTendril's operator) that approves rewards within those terms. Nothing can change the terms afterwards, and there is no admin, upgrade or pause path.

**Reward formula:** the same as OutcomeRewardsEscrow, `base + qualityBonus × quality / 100 + outcomeBonus × outcomes`. GrowTendril's open campaigns currently use the base reward only, so every approved person gets the same fixed amount.

| Constant | Value | Purpose |
|---|---|---|
| `refundHold` | 72 hours | Time between approving a reward and paying it, during which the owner can object |
| `REVIEW_WINDOW` | 7 days | Rewards can be approved until this long after the deadline; unused money is returned after it |
| `MAX_CAMPAIGN_LENGTH` | 365 days | Furthest a deadline can be set |

| Function | Who can call | What it does |
|---|---|---|
| `createCampaign` | Funder | Creates and funds a campaign and names its agent (or none). The ID is derived from the funder's address. |
| `setAgent` | Campaign owner | Replaces or removes the agent at any time. Removing it stops automatic approval immediately. |
| `queueReward` | Owner or current agent | Approves one reward per recipient, up to the number of spots, until 7 days after the deadline. The agent can't approve the owner, itself, or anyone the owner objected to. |
| `object` | Campaign owner | Cancels a waiting reward before its hold ends. The money goes back into the campaign and the spot is freed. |
| `claim` | Anyone | Pays the bound recipient once the hold has passed |
| `refundUnused` | Campaign owner | Returns money no reward is using, after the review window |
| `campaignKey`, `hasReward`, `objectedTo` | View | Campaign ID from a funder and salt; whether a recipient holds a reward; whether the owner objected to them |

Events: `CampaignFunded`, `AgentChanged`, `RewardQueued`, `RewardObjected`, `RewardPaid` and `UnusedRefunded`.

**What a stolen agent key can do.** It can only approve rewards in live campaigns that still name it, at the fixed amount, one per address, up to the free spots. Each of those rewards waits 72 hours, and the owner can object to every one and remove the agent with `setAgent`, which returns all of that money to the campaign. The key can never touch a workspace contract, the owner's wallet or another campaign.

**Who signs each transaction.** The business signs the USDC approval, `createCampaign`, `object`, `setAgent` and `refundUnused` from its own wallet. GrowTendril's agent signs `queueReward` for approved claims. After the hold, the participant has a day to send `claim` for their own reward from their own wallet; if they don't, GrowTendril's agent relays it. Every one of these carries the attribution tag at the end of its calldata. Agreeing to the terms is a free wallet signature, not a transaction.

**Watching for surprises.** Every 5 minutes the app compares each campaign's reward count on Celo with the claims it approved. If Celo shows more, it opens a ledger exception, emails the owner and shows a warning on the campaign page, while there is still time to object.

### Guarantees enforced onchain

- Funds reserved for open payments can't be withdrawn until those payments are rejected, cancelled or executed.
- Mission and experiment spending never exceeds their budgets.
- A payment to a person always needs approval from someone other than the proposer.
- Whoever adds a payee must wait 24 hours before approving a payment to that payee.
- Payments are rechecked against the policy in force when they execute, so tightening a limit also covers payments already queued.
- A local-currency payout spends at most the approved USD₮, delivers at least the approved minimum, leaves no allowance open, and is atomic.
- The agent's key can't withdraw, change rules or roles, or approve its own proposals.
- Ledger outcome totals only rise, and checkpoints can't fork, skip or rewrite the hash chain.
- Each escrow reward is paid at most once, for its recorded amount, and only to its bound recipient.
- In an open campaign, only the owner or the agent it currently names can approve a reward, never above the campaign's terms or its spots, and never to someone the owner objected to.
- An objected reward is never paid, an objection is only possible during the hold, and a payout is only possible after it.

### External contracts

Contracts on Celo mainnet that GrowTendril calls or integrates with:

| Contract | Address | Used for |
|---|---|---|
| USDC | [`0xcebA9300f2b948710d2653dD7B07f33A8B32118C`](https://celoscan.io/address/0xcebA9300f2b948710d2653dD7B07f33A8B32118C) | Workspace funds, payouts, x402 payments, creator escrow and billing |
| USD₮ | [`0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e`](https://celoscan.io/address/0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e) | Workspace funds and the source currency for local-currency payouts |
| Textile FX LimitOrderReactor | [`0xa9AA0a64769cBed4d3B1Ceb4Df01CdE915C235b3`](https://celoscan.io/address/0xa9AA0a64769cBed4d3B1Ceb4Df01CdE915C235b3) | Settles USD₮ to local-currency conversions |
| ERC-8004 identity registry | [`0x8004A169FB4a3325136EB29fA0ceB6D2e539a432`](https://celoscan.io/address/0x8004A169FB4a3325136EB29fA0ceB6D2e539a432) | Registers the agent's onchain identity |

**Local-currency payout tokens** (all six are registered in the deployed factory):

| Token | Currency | Address | Decimals |
|---|---|---|---|
| cNGN | Nigerian naira | [`0xF6829D7393dAe24509eb1E52eE8e572e2E271a4f`](https://celoscan.io/address/0xF6829D7393dAe24509eb1E52eE8e572e2E271a4f) | 6 |
| IDRX | Indonesian rupiah | [`0x18Bc5bcC660cf2B9cE3cd51a404aFe1a0cBD3C22`](https://celoscan.io/address/0x18Bc5bcC660cf2B9cE3cd51a404aFe1a0cBD3C22) | 2 |
| wARS | Argentine peso | [`0x0DC4F92879B7670e5f4e4e6e3c801D229129D90D`](https://celoscan.io/address/0x0DC4F92879B7670e5f4e4e6e3c801D229129D90D) | 18 |
| wBRL | Brazilian real | [`0xD76f5Faf6888e24D9F04Bf92a0c8B921FE4390e0`](https://celoscan.io/address/0xD76f5Faf6888e24D9F04Bf92a0c8B921FE4390e0) | 18 |
| wMXN | Mexican peso | [`0x337E7456B420bD3481e7FA61fA9850343d610d34`](https://celoscan.io/address/0x337E7456B420bD3481e7FA61fA9850343d610d34) | 18 |
| wCOP | Colombian peso | [`0x8a1D45e102e886510e891d2Ec656a708991e2D76`](https://celoscan.io/address/0x8a1D45e102e886510e891d2Ec656a708991e2D76) | 18 |

Each business may also use an **Altana smart wallet**: a passkey-owned contract account on Celo, created per business. Its address is the business's own, so it isn't listed here.

The full trust model, invariants and known limits are in [the protocol notes](docs/celo/PROTOCOL.md).

---

## Celo integrations

| Integration | How GrowTendril uses it | Code |
|---|---|---|
| **Celo mainnet** | The only chain the app spends on. Every transaction is signed for chain ID 42220, direct payments and x402 payments first confirm the RPC is Celo mainnet, and cross-chain spending is disabled. | [`config.ts`](src/server/integrations/celo/config.ts), [`client.ts`](src/server/integrations/celo/client.ts) |
| **Stablecoins** | USDC and USD₮ hold workspace funds and pay people. Balances and settlements are read straight from the token contracts and their `Transfer` logs. Native CELO is used only for gas. | [`wallet-balance.ts`](src/server/integrations/celo/wallet-balance.ts), [`billing/celo.ts`](src/server/domain/billing/celo.ts) |
| **Workspace contracts** | Hold each business's funds and enforce its rules. The app links a workspace only if it came from the factory, was created for that business and grants the agent the operator role. | [`protocol.ts`](src/server/integrations/celo/protocol.ts) |
| **Attribution tags (ERC-8021)** | Every transaction the agent sends carries the issued attribution tag as calldata. The app refuses to sign without one. | [`client.ts`](src/server/integrations/celo/client.ts) |
| **x402 v2, buyer** | The agent pays for research per request. It reads the seller's quote, applies the spending policy, then signs a USDC authorization for that exact amount. The signer refuses anything that isn't a Celo USDC authorization. | [`x402.ts`](src/server/integrations/celo/x402.ts), [`signer.ts`](src/server/integrations/celo/signer.ts) |
| **x402 v2, seller** | The research API charges for endpoints through Celo's x402 facilitator and settles to a PayTo address. A failed response is never charged. | [`services/signals-api`](services/signals-api) |
| **Self Agent ID** | Proves a verified human stands behind the agent. The agent signs its research requests with it, and the research API checks callers' Self identity before payment. The payer must be that same verified identity. | [`self.ts`](src/server/integrations/celo/self.ts) |
| **ERC-8004** | Registers the agent's onchain identity. Its public metadata is served at `/.well-known/agent-registration.json`. | [`celo-register.ts`](scripts/celo-register.ts), [route](src/app/.well-known/agent-registration.json/route.ts) |
| **Textile FX** | Converts approved USD₮ into a local stablecoin. Before signing, the app checks the quote's settlement contract, wallet, chain, amount and expiry, and refuses a minimum payout below 85% of the live rate. | [`textile.ts`](src/server/integrations/celo/textile.ts), [`corridors.ts`](src/server/integrations/celo/corridors.ts) |
| **Altana agent wallets** | The business owns a passkey wallet. The server creates a session key for the agent, sends only its public key to the browser, stores the private key encrypted, and treats the key as granted or revoked only after reading the wallet contract. The grant limits which token functions the agent can call and how much it can spend per day, week or month. | [`altana.ts`](src/server/integrations/celo/altana.ts) |
| **Browser wallets** | Owners approve payments, freeze spending and withdraw from their own wallet. The app switches the wallet to Celo mainnet, or adds the network if needed. | [`celo-browser.ts`](src/lib/celo-browser.ts) |

## Payment flows

| Flow | Path |
|---|---|
| **Pay a person** | Agent proposes → contract reserves funds → owner approves in their wallet → agent executes → app confirms the exact USDC or USD₮ transfer on Celo |
| **Local-currency payout** | Agent proposes a USD₮ payment with a minimum payout → owner approves → app gets a firm Textile FX quote → contract converts and delivers atomically → app confirms delivery |
| **Paid research (buyer)** | Agent fetches the 402 quote → policy check → signs the exact USDC amount → seller settles on Celo → app records the settlement transaction |
| **Paid research (seller)** | Caller signs with Self → identity check → x402 payment → research response; failed responses aren't charged |
| **Open reward campaign** | Business sets the money aside in CampaignEscrow → person joins and signs the terms with their payout wallet → does the task and sends the link → GrowTendril checks it and its agent approves the reward → 72-hour hold, during which the owner can object → the person collects it from their own wallet, or the agent sends it a day later |
| **Contest** | Business sets the prizes aside in CampaignEscrow → people sign the terms, post and enter → entries close → each post is read again and scored three times, without the writer's name → fixed rules rank every entry → the agent approves the top ones, each carrying the ranking's fingerprint → 72-hour hold, during which the owner can object → the winner collects, or the agent sends it a day later |
| **Creator rewards (invite-only)** | Business funds a campaign in escrow → creators deliver → business queues rewards → 72-hour hold, with a dispute path → anyone relays the claim to the creator |
| **Service credit** | The customer sends USDC to the billing address → the app matches the `Transfer` log to an invoice → credit is added. Native CELO never pays an invoice. |

If a payment's result can't be confirmed (for example, a seller or relay stops responding after a signed authorization has been sent), the funds stay committed and the payment is flagged for review. It is never sent twice automatically.

---

## Technology and tools

### Application

| Tool | Version | Used for |
|---|---|---|
| [Next.js](https://nextjs.org) | 15.5 | Web framework: App Router, server components, server actions and API routes |
| [React](https://react.dev) | 19 | User interface |
| [TypeScript](https://www.typescriptlang.org) | 5.9 | Language for the app, services, scripts and tests |
| [Tailwind CSS](https://tailwindcss.com) | 4 | Styling, through `@tailwindcss/postcss` and PostCSS |
| [Lucide](https://lucide.dev) | `lucide-react` | Icons |
| [Fontsource](https://fontsource.org) | — | Self-hosted Hanken Grotesk, JetBrains Mono and Shantell Sans fonts |
| [Zod](https://zod.dev) | 4 | Validating external API responses, including Textile FX quotes |
| [Express](https://expressjs.com) | 5 | HTTP server for the research API |
| [tsx](https://tsx.is) | 4 | Runs TypeScript scripts, the worker and the research API |
| `server-only` | — | Stops server modules from being bundled into browser code |

### Blockchain

| Tool | Used for |
|---|---|
| [viem](https://viem.sh) 2 | Every Celo read and write: clients, contract calls, ABI encoding, typed-data signing, log scanning and nonce management |
| [`@celo/attribution-tags`](https://github.com/celo-org/attribution-tags) | Encodes the attribution tag appended to every transaction |
| [`@x402/core`, `@x402/evm`, `@x402/express`](https://www.x402.org) | x402 v2 payments: the buyer's exact-payment scheme and the seller's payment middleware |
| [`@selfxyz/agent-sdk`](https://docs.self.xyz/docs/agent-id/overview/) | Self Agent ID request signing and verification on mainnet |
| [`@altananetwork/sdk`](https://altana.network) | Altana smart wallets, session keys and relayed execution |
| [Solidity](https://soliditylang.org) 0.8.30 | Smart contract language |
| [Foundry](https://getfoundry.sh) | `forge` to build and test contracts, including invariant fuzzing; `anvil` for private Celo mainnet forks |
| [Sourcify](https://sourcify.dev) | Public source verification of the deployed contracts |
| [Celoscan](https://celoscan.io) | Block explorer links, and optional source publication with `ETHERSCAN_API_KEY` |

### Data and security

| Tool | Used for |
|---|---|
| [PostgreSQL](https://www.postgresql.org) with [`pg`](https://node-postgres.com) | Production database |
| [Drizzle ORM](https://orm.drizzle.team) and `drizzle-kit` | Schema, queries and migrations |
| [PGlite](https://pglite.dev) | Embedded PostgreSQL for local development and tests |
| Node.js `crypto` | AES-256-GCM encryption of stored secrets, scrypt password hashing, HMAC-signed conversion events and Ed25519-signed portable receipts |

### External services

| Service | Used for |
|---|---|
| [Forno](https://docs.celo.org) (`forno.celo.org`) | Default Celo mainnet RPC; any RPC can be set with `CELO_MAINNET_RPC` |
| [Celo x402 facilitator](https://x402.celo.org) | Verifies and settles x402 payments for the research API |
| [Textile FX API](https://app.textilecredit.com) | Price previews and firm quotes for local-currency conversions |
| [Self](https://docs.self.xyz/docs/agent-id/overview/) | Human-backed agent identity, proven with a passport |
| [Altana](https://altana.network) | Passkey smart wallets and the transaction relay |
| [Google Gemini](https://ai.google.dev) | Default language model for planning, writing and scoring contest entries, with a fallback list of models |
| [Anthropic Claude](https://www.anthropic.com/api) | Alternative language model, through `@anthropic-ai/sdk` |
| [Resend](https://resend.com) | Verification codes, invites, billing notices and alerts by email |
| [Google OAuth](https://developers.google.com/identity) | "Continue with Google" sign-in |
| X API, Bluesky, Reddit, YouTube Data API, GitHub REST API, Hacker News (Algolia) and RSS | Public research sources. Bluesky, Hacker News, Reddit and RSS work without keys; a source that needs credentials stays off until they are set. No source ever returns made-up results. |

### Development and operations

| Tool | Used for |
|---|---|
| [Vitest](https://vitest.dev) | Application test suite |
| [GitHub Actions](https://github.com/features/actions) | Type check, app tests, production build and contract tests on every push to `main` |
| [Docker](https://www.docker.com) | Production image on Node.js 22 |
| [Railway](https://railway.com) | Hosting for the web app and the optional research API, with the Railway CLI for settings uploads |

---

## Repository structure

```
contracts/                  Solidity contracts, Foundry tests and deployment records
  src/protocol/             GrowthFactory, GrowthWorkspace, GrowthLedger
  src/                      OutcomeRewardsEscrow, CampaignEscrow
  test/                     Unit tests, invariant tests and forked-USDC tests
  deployments/              Deployment records, including celo-mainnet.json
src/
  app/                      Next.js routes: marketing site, sign-in, workspace UI (/app/*), billing, campaign and creator pages, API
  components/               UI components
  lib/                      Shared helpers, contract ABIs, the browser wallet client and Merkle utilities
  server/
    actions/                Server actions behind the UI
    auth/                   Sessions, passwords and Google sign-in
    db/                     Database schema and client
    domain/                 Agent, growth, scoring, billing, notifications and reconciliation logic
    integrations/celo/      Contracts, stablecoins, x402, Self, Textile FX, Altana and attribution
    integrations/llm/       Gemini and Claude clients
    integrations/providers/ Public research sources
    jobs/                   Scheduler, queue and background worker
    security/               Encryption, HMAC and safe outbound HTTP
services/signals-api/       Optional paid research API (x402 and Self)
packages/growth-tools/      Shared toolkit: escrow artifacts, deployed-code checks, outcome and evidence helpers
scripts/                    Deploy, register, readiness, end-to-end, settings and reconciliation scripts
drizzle/                    Database migrations
tests/                      Application tests
docs/                       User guide, protocol notes, deployment guide and validation results
```

---

## Getting started

### Prerequisites

- Node.js 22 (22.12 or later), 24, or 26 and later
- npm
- [Foundry](https://getfoundry.sh), for the contracts and the fork tests
- Optional: PostgreSQL. Without it, a local PGlite database is used.

### Run the app locally

```sh
git clone https://github.com/drained69/growtendril-celo.git
cd growtendril-celo
npm ci
cp .env.example .env
```

Set `APP_URL` in `.env`:

```sh
APP_URL=http://localhost:3000
```

Start the development server:

```sh
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

In development, `SESSION_SECRET` and `ENCRYPTION_KEY` are generated automatically under `.data/`. Integrations you haven't configured stay off and never fabricate results.

### Build and test the contracts

```sh
cd contracts
forge build
forge test --no-match-contract Fork
```

---

## Configuration

All settings are environment variables. [`.env.example`](.env.example) lists every one with a short explanation. Keep every secret on the server, and never prefix one with `NEXT_PUBLIC_`.

| Group | Variables | Notes |
|---|---|---|
| **Core** | `DATABASE_URL`, `APP_URL`, `SESSION_SECRET`, `ENCRYPTION_KEY` | Required in production. `SESSION_SECRET` needs at least 32 characters; `ENCRYPTION_KEY` must be 32 bytes. `openssl rand -hex 32` produces a value that works for either. |
| **Agent wallet** | `CELO_AGENT_PRIVATE_KEY`, `CELO_AGENT_PROJECT_ID`, `CELO_ATTRIBUTION_CODE`, `CELO_AGENT_ID`, `CELO_MAINNET_RPC` | A dedicated key bound to one workspace. The app won't sign without the attribution tag. |
| **Contracts** | `CELO_GROWTH_FACTORY`, `CELO_GROWTH_LEDGER`, `CELO_REWARDS_ESCROW`, `CELO_CAMPAIGN_ESCROW` | Addresses printed by `npm run celo:deploy`. Open reward campaigns can't be funded until `CELO_CAMPAIGN_ESCROW` is set. |
| **Identity** | `SELF_AGENT_ENABLED` | Set to `1` only after the agent wallet has completed Self Agent ID. |
| **Payments** | `TEXTILE_API_KEY`, `CELO_RESEARCH_URLS`, `BILLING_CELO_ADDRESS` | Textile partner key, x402 research sellers to buy from, and the address that receives customer credit top-ups. |
| **Research API** | `X402_API_KEY`, `SIGNALS_PUBLIC_URL`, `SIGNALS_SELLER_ADDRESS`, `SIGNALS_API_PORT` | Only for running `services/signals-api`. |
| **AI** | `GEMINI_API_KEY`, `GEMINI_MODEL`, `ANTHROPIC_API_KEY`, `ANTHROPIC_WORKSPACE_ID`, `LLM_PROVIDER` | Gemini is used when its key is set, otherwise Claude. `LLM_PROVIDER` forces one. |
| **Research sources** | `GITHUB_TOKEN`, `X_BEARER_TOKEN`, `YOUTUBE_API_KEY`, `REDDIT_CLIENT_ID`, `REDDIT_CLIENT_SECRET`, `REDDIT_USER_AGENT`, `RSS_FEEDS` | All optional. |
| **Email and sign-in** | `RESEND_API_KEY`, `EMAIL_FROM`, `OPERATOR_EMAIL`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | The Google redirect URI is `<APP_URL>/api/auth/google/callback`. |
| **Receipts and scheduling** | `CELO_RECEIPT_SIGNING_KEY`, `CRON_SECRET` | Optional Ed25519 key for portable receipts, and a secret for an external scheduler. |
| **Deployment** | `CELO_DEPLOYER_PRIVATE_KEY`, `ETHERSCAN_API_KEY` | Optional separate deployer, and optional Celoscan source publication. |
| **Runtime** | `GROWTHOS_WORKER`, `WORKER_INTERVAL_MS`, `PGLITE_DIR`, `GROWTHOS_CLAUDE_MODEL` | `GROWTHOS_WORKER=off` stops the in-process worker (used during builds). `WORKER_INTERVAL_MS` sets how often it runs. `PGLITE_DIR` picks the local development database folder. `GROWTHOS_CLAUDE_MODEL` overrides the Claude model. |

## Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Starts the app in development mode on port 3000 |
| `npm run build` / `npm start` | Production build and server |
| `npm run typecheck` | TypeScript check |
| `npm test` | Application test suite (Vitest) |
| `npm run signals` | Starts the optional paid research API |
| `npm run doctor` | Readiness check for production: names every missing setting and checks balances and identity onchain |
| `npm run celo:e2e` | Runs the app against the real contracts on a private Celo mainnet fork |
| `npm run celo:proof` | Re-reads the key mainnet transactions and checks each one's result, signer and attribution tag. Sends nothing |
| `npm run celo:deploy` | Deployment preflight: cost, balance and readiness. Sends nothing. |
| `npm run celo:deploy -- --rehearse` | Full deployment and a real-USDC payment on a private fork |
| `npm run celo:deploy -- --broadcast --confirm-mainnet` | Deploys to Celo mainnet. Spends real CELO. |
| `npm run celo:deploy -- --verify` | Retries source verification of a finished deployment |
| `npm run celo:register` | Previews the ERC-8004 registration. Add `-- --submit` to send it. |
| `npm run celo:env:push` | Uploads allowed settings to the hosted app. Never uploads private keys. |
| `npm run ledger:exceptions` | Lists payments where the app's records and the chain disagree, so they can be reviewed |
| `npm run db:generate` | Generates a database migration |

## Testing

```sh
npm run typecheck
npm test
cd contracts && forge test --no-match-contract Fork && cd ..
npm run celo:e2e
npm run celo:deploy -- --rehearse
```

None of these send a real transaction. `celo:e2e` and `--rehearse` need `anvil` from Foundry and start a private fork of Celo mainnet.

| Suite | Coverage |
|---|---|
| Application tests | 649 tests in 55 files: payments, policy, receipts, monthly budgets, open campaigns, contests, x402, Textile FX, Self, Altana, billing, authentication, security boundaries and the growth domain |
| Contract tests | 72 Foundry tests, including 16 invariant tests |
| Invariant fuzzing | 16 safety rules with the agent's key treated as stolen: 11 for the workspace, ledger and creator escrow, each also checked across 512,000 random actions, and 5 for CampaignEscrow |
| Forked-USDC tests | Both escrows against the real Celo USDC contract |
| End-to-end fork test | 22 checks of the real server code against the real contracts |
| Mainnet proof | `npm run celo:proof`: 6 key mainnet transactions re-read from Celo, including the Textile FX conversion and the Altana revoke |

The end-to-end run checks that:

- A person can't be paid without the owner's onchain approval, and the server key can't bypass it.
- A payment is marked settled only after Celo shows the exact transfer.
- Rejection frees reserved funds, and the kill switch stops new payments.
- The owner can remove and restore the agent, and withdraw all unreserved funds.
- Outcomes and decision receipts are recorded onchain, and a forged record fails verification.

Full results are in [Validation](docs/celo/VALIDATION.md).

## Deployment

- **Contracts.** Follow [the deployment guide](docs/celo/DEPLOYMENT.md). Deployment is resumable, tags every transaction, re-reads the deployed settings and publishes the source for verification.
- **App.** The [`Dockerfile`](Dockerfile) builds a Node.js 22 image that serves on port 3000; development tools are pruned from the final image. Upload settings with `npm run celo:env:push`, and add the agent key in the hosting dashboard yourself.
- **Research API (optional).** Deploy the same image as a second service with the start command `npm run signals`. See [the deployment guide](docs/celo/DEPLOYMENT.md#7-run-the-paid-research-service-optional).
- **Health check.** `/api/health` reports database availability and which integrations are configured.

## Security

**Design principles**

- **The agent key is treated as stealable.** Even with it, an attacker can't withdraw, change limits or roles, approve payments, or pay a person without the owner's approval.
- **The owner is always in control.** From the **Payout account** page they can pause all payments, remove the agent and withdraw everything not reserved for an open payment. In an open campaign they can object to any reward during its 3-day hold, remove GrowTendril's permission and take back unused money.
- **The browser checks the contract before money moves.** Before funding an open campaign, the page checks that the address holds the reviewed CampaignEscrow code with Celo USDC and a 72-hour hold.
- **The AI judge can't move money.** It sees one post's words at a time, as data, and returns scores with a quote that must really be in the post. Winners follow from the scores by fixed rules, the number and size of prizes are fixed in the contract, and every winner waits the 3-day hold. Posts that talk to the judge are set aside for a person.
- **Settled means settled.** A payment counts only after the exact token transfer appears on Celo. An unknown outcome is held for review, never retried blindly.
- **Secrets stay on the server.** Stored credentials and session keys are encrypted with AES-256-GCM. Keys are never sent to the browser or to a language model.
- **Hardened web surface.** A content security policy, HSTS, safe outbound HTTP for user-supplied URLs, and HMAC-signed conversion events with replay protection.

**Reviews.** The contracts have had a line-by-line internal review, invariant fuzzing and a partial automated audit, with every candidate finding checked by hand. They have not had an independent human audit. Production dependency advisories: 0.

**Known limits** are listed in [the protocol notes](docs/celo/PROTOCOL.md#known-limits).

**Reporting a vulnerability.** Please report it privately through the repository's [Security tab](https://github.com/drained69/growtendril-celo/security) instead of opening a public issue.

## Project status

| Area | Status |
|---|---|
| **Contracts** | Five contracts live on Celo mainnet and source-verified |
| **Web app** | Live at [celo.growtendril.xyz](https://celo.growtendril.xyz). Open reward campaigns went live on November 28, 2026 |
| **Agent identity** | Registered as ERC-8004 agent #10149 on November 26, 2026 ([transaction](https://celoscan.io/tx/0x98733983a1c68fdeecb50b5e141bbfcee1b9c3d55abb9adca94df33f0b2c9449)) |
| **Workspace contracts** | The first one was created on November 25, 2026 ([`0x5f90…ec0c`](https://celoscan.io/address/0x5f904e5647211c854dc48fd4fa5716faa048ec0c)), and a second on November 29 ([transaction](https://celoscan.io/tx/0xcdaa8c36bbca9281fa639e857521d602c7b9661aab46c954945942afbb80b392)) |
| **Ledger** | The agent saved its first record of a scan, 58 items, on November 30, 2026 ([transaction](https://celoscan.io/tx/0x306fa63a91cd29bf42d2fbab14732eb95c0018fe3e2b5109d84fed79729092cb)), and what it learned from it ([transaction](https://celoscan.io/tx/0xe42a653e4de1c4e86af6aed33282a17aa70e5fed0228c298e277354a5ff0657b)) |
| **Open reward campaign** | The first one was funded with 1 USDC on November 30, 2026 ([transaction](https://celoscan.io/tx/0x49d190acd83e90103558de75b90d565da480ef8c31e1c0dfcaf76f87ce661095)). Nobody has been paid from it yet |
| **Altana wallet** | A passkey wallet [gave the agent a limited key](https://celoscan.io/tx/0x18ae2abfa3aaa7fd5869e87a209ed6abbbe575dc1975fe79ce137c714b12886e) and [sent 2 USDC](https://celoscan.io/tx/0x6c0d187b9f4a2c2caf56e3cdb172d23119f1045d9039069ca5eef96049c22e4d) on November 26, 2026. The limited key signed that payment. It was a test between the team's own wallets: the recipient, [`0x8C6e…F54F`](https://celoscan.io/address/0x8C6eE34413f0c7D472Ab157fbED84De1234EF54F), is the wallet that later funded the campaign above |
| **Local-currency payout** | On December 3, 2026, Paytag's Payout account [`0x0f60…472E`](https://celoscan.io/address/0x0f60d41EAa9bcefEC6F2212aFc379f688b69472E) converted 2 USD₮ into 2,881.97 cNGN through Textile FX and delivered it to a creator's wallet in one `executeCorridor` transaction ([conversion](https://celoscan.io/tx/0xc09bbfeebbad9cbfa2d1986d9c2a59618f5f2d3d0262e9956be96639557d55cd)), after the owner approved it in their own wallet ([approval](https://celoscan.io/tx/0x4cf0ca377b3c502d33ea8e3716669e8dd60160d59a7f9ab8afb57c1e4e8bdf0a)). Both carry the attribution tag |
| **Altana revoke** | On December 3, 2026, the owner took the agent's key back ([transaction](https://celoscan.io/tx/0xbc76392d2ccb64f285d13b8c26197b67ce0ef12b0770659ce6e7110acc112c0c)) |
| **Where the activity comes from** | The team's own wallets, used to set up and test each part, and Paytag, the first business onboarded. The team set Paytag up and funded its wallet, so its activity is a guided first run, not independent use |
| **Not yet on mainnet** | Self verification, an x402 payment, a campaign reward paid out, and activity from a business the team didn't fund |
| **Agent Vault** | Not implemented |

Run `npm run celo:proof` to re-read the key mainnet transactions from Celo and check each one's result, signer and attribution tag. It sends nothing. [Validation](docs/celo/VALIDATION.md) lists every check that passed and what isn't verified yet.

## Built for Celo

GrowTendril is an entry for Celo's **[Agents Open for Business](https://www.loops.house/agents-open-for-business)** hackathon.

**Who it's for.** A small business that needs customers, has no growth team, and can't hand an AI its money. GrowTendril does the work a growth hire would do, and the owner stays in charge of every payment. Open reward campaigns are how people outside the business meet it: the business funds a campaign from its own wallet, and anyone with the link joins, does the task and gets paid on Celo.

### What was built during the event

The repository's first commit is from November 24, 2026. **Since** shows the date each part was started, or links to the commit that added it later.

| Built for Celo | Code | Since |
|---|---|---|
| **Onchain workspaces:** one contract per business that holds its money, limits, approvals and kill switch, plus a public ledger of results | [`GrowthFactory`](contracts/src/protocol/GrowthFactory.sol) · [`GrowthWorkspace`](contracts/src/protocol/GrowthWorkspace.sol) · [`GrowthLedger`](contracts/src/protocol/GrowthLedger.sol) | November 24, 2026 |
| **The app on those contracts:** linking, proposing, approving, paying and recording, signed by the owner's own wallet | [`protocol.ts`](src/server/integrations/celo/protocol.ts) · [`workspace-contract.tsx`](src/components/features/wallet/workspace-contract.tsx) · [`celo-browser.ts`](src/lib/celo-browser.ts) | November 24, 2026 |
| **Local-currency payouts** through Textile FX, with a minimum payout the contract enforces | [`textile.ts`](src/server/integrations/celo/textile.ts) · [`corridors.ts`](src/server/integrations/celo/corridors.ts) · [`corridor-payout.ts`](src/server/domain/agent/corridor-payout.ts) | November 24, 2026 |
| **Self Agent ID:** signed research requests, and a research API that checks the caller's human-backed identity before it charges | [`self.ts`](src/server/integrations/celo/self.ts) · [`identity.ts`](services/signals-api/identity.ts) | November 24, 2026 |
| **Altana passkey wallets** with capped, expiring agent keys, passkey payments and withdrawals | [`altana.ts`](src/server/integrations/celo/altana.ts) · [`altana-owner.ts`](src/lib/altana-owner.ts) | November 24, 2026, [`a4d1aa7`](https://github.com/drained69/growtendril-celo/commit/a4d1aa7), [`a4ccb12`](https://github.com/drained69/growtendril-celo/commit/a4ccb12) |
| **ERC-8004 registration and attribution tags** on every agent transaction | [`celo-register.ts`](scripts/celo-register.ts) · [`client.ts`](src/server/integrations/celo/client.ts) | November 24, 2026 |
| **Safety tests:** invariant fuzzing with a stolen agent key, and the app run end to end on a Celo fork | [`Invariants.t.sol`](contracts/test/Invariants.t.sol) · [`celo-e2e.ts`](scripts/celo-e2e.ts) | November 24, 2026, [`f3587c9`](https://github.com/drained69/growtendril-celo/commit/f3587c9) |
| **Deployment tooling:** resumable, tagged, read back from chain and source-verified | [`celo-deploy.ts`](scripts/celo-deploy.ts) · [`celo-doctor.ts`](scripts/celo-doctor.ts) | November 24, 2026 |
| **Monthly budget:** one number the owner sets, from which every onchain limit follows | [`budget.ts`](src/lib/budget.ts) · [`monthly-budget.ts`](src/server/domain/growth/monthly-budget.ts) | [`9a9faca`](https://github.com/drained69/growtendril-celo/commit/9a9faca) |
| **Open reward campaigns:** a new escrow contract, join pages, claim checks and payouts | [`CampaignEscrow`](contracts/src/CampaignEscrow.sol) · [`open-campaigns.ts`](src/server/domain/growth/open-campaigns.ts) · [`open-claim-check.ts`](src/server/domain/growth/open-claim-check.ts) | [`784b5f8`](https://github.com/drained69/growtendril-celo/commit/784b5f8), [`2982452`](https://github.com/drained69/growtendril-celo/commit/2982452) |
| **AI-judged contests:** every post scored and ranked against a published rubric, the best paid from the same escrow | [`contest-judge.ts`](src/server/domain/growth/contest-judge.ts) · [`contests.ts`](src/server/domain/growth/contests.ts) · [rules](src/lib/contests.ts) | December 1, 2026 |

**What came before.** GrowTendril's growth engine existed before this event and was brought in on November 22, 2026: the web app and its database, research sources, scoring, the approval and payment records, billing, invite-only creator campaigns with `OutcomeRewardsEscrow`, the x402 payment code, the research API server and the shared toolkit. Those parts were adapted to Celo and aren't counted in the table.

### Tracks

| Track | What GrowTendril does | Where it stands |
|---|---|---|
| **Altana Agent Wallets** | The owner's passkey wallet gives the agent a key with a spending cap, an allowlist of functions and an end date, and can take it back at any time | Live on mainnet: a wallet gave the agent its key and sent a test payment to the team's own wallet on November 26, and the owner took the key back on December 3 ([revoke](https://celoscan.io/tx/0xbc76392d2ccb64f285d13b8c26197b67ce0ef12b0770659ce6e7110acc112c0c)) |
| **Stablecoin Corridors (Textile FX)** | Pays creators in cNGN, IDRX, wARS or wBRL, Textile's live corridors on Celo, and in wMXN or wCOP when a maker quotes them. The workspace contract converts and delivers in one transaction | Live on mainnet: 2 USD₮ converted to 2,881.97 cNGN and delivered to a creator in one transaction on December 3 ([conversion](https://celoscan.io/tx/0xc09bbfeebbad9cbfa2d1986d9c2a59618f5f2d3d0262e9956be96639557d55cd)). The paying business was set up and funded by the team |
| **Self Agent ID** | The agent proves a verified human stands behind it when it buys research, and the research API serves only agents that can prove the same | Built and tested. Passport proof and mainnet service still to come |

### Entry requirements

| Requirement | Where |
|---|---|
| ERC-8004 registration from the agent wallet | Agent #10149, [`0xb630…7627`](https://celoscan.io/address/0xb630A602711b56B2b7AAfD0535E55a83387C7627) · [metadata](https://celo.growtendril.xyz/.well-known/agent-registration.json) |
| Public repository | [github.com/drained69/growtendril-celo](https://github.com/drained69/growtendril-celo) |
| Issued attribution tag | `celo_bcac2d372bd6`, added by [`attributionSuffix`](src/server/integrations/celo/client.ts#L8). Altana's relay carries it in the inner call |
| Celo mainnet only | Chain ID 42220, the only chain the app signs for |

## Documentation

| Document | Contents |
|---|---|
| [Walkthrough](docs/celo/WALKTHROUGH.md) | The user journey with screenshots, and every real mainnet transaction |
| [User guide](docs/USER_GUIDE.md) | Using the app, from sign-up to approving payments |
| [Protocol notes](docs/celo/PROTOCOL.md) | Contracts, trust model, invariants and known limits |
| [Deployment guide](docs/celo/DEPLOYMENT.md) | Running your own copy: contracts, hosting, identity, Self, Textile FX, Altana and the research API |
| [Validation](docs/celo/VALIDATION.md) | Test results and what is not yet verified |

## Contributing

Issues and pull requests are welcome. Before opening a pull request, run the type check, the app tests and the contract tests:

```sh
npm run typecheck && npm test && (cd contracts && forge test --no-match-contract Fork)
```

Changes to the contracts should include tests, and any change to an onchain guarantee should update [the protocol notes](docs/celo/PROTOCOL.md).

## License

The repository root has no license yet, so all rights are reserved by default. [`packages/growth-tools`](packages/growth-tools) is licensed under Apache 2.0.

## Acknowledgements

Built on [Celo](https://celo.org), with [Textile FX](https://app.textilecredit.com), [Self](https://self.xyz), [Altana](https://altana.network), [x402](https://x402.celo.org) and the [ERC-8004](https://eips.ethereum.org/EIPS/eip-8004) agent identity standard.
