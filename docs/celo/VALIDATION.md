# Validation

Last run: **December 3, 2026**. This page lists what has been checked, what is live on Celo mainnet, and what hasn't been verified yet.

## Passed

| Check | How to run it | Result |
|---|---|---|
| TypeScript and production build | `npm run typecheck` · `npm run build` | Clean |
| App tests | `npm test` | 649 passed in 55 files |
| Contract tests | `cd contracts && forge test --no-match-contract Fork` | 72 passed, including 16 invariant tests |
| Contract tests against real Celo USDC | `cd contracts && forge test --match-contract Fork --fork-url https://forno.celo.org` | 2 passed, one full cycle for each escrow |
| App against the real contracts, on a private Celo fork | `npm run celo:e2e` | 22 of 22 checks passed |
| Deployment rehearsal, on a private Celo fork | `npm run celo:deploy -- --rehearse` | Passed: all contracts deployed and read back, the agent blocked without approval, a workspace payment and an open campaign paid, objected to and refunded |
| Clean install from the lockfile | `npm ci` | Passed |
| Production dependency advisories | `npm audit --omit=dev` | 0 |

None of these sends a real transaction. The app tests also cover terms hashing, money caps, join refusals, the claim decision matrix, prompt-injection text in posts, a payout job that never queues or pays twice when run again or after a lost receipt, and the alert for a reward the app didn't approve.

## Live on Celo mainnet

| What | Evidence |
|---|---|
| Five contracts, deployed November 25 and 27, 2026 | Source-verified on Sourcify. Settings were read back from the chain after deployment. Each deployment transaction carries the attribution tag. Addresses and hashes are in the [deployment record](../../contracts/deployments/celo-mainnet.json) |
| First workspace contract, November 25 | [`0xb09a…9578`](https://celoscan.io/tx/0xb09a20f8b503681b13369419c517e3cf2c9cbd3aa4eb68bc2464969b71df9578), sent by the owner's wallet, with the attribution tag |
| ERC-8004 agent #10149, November 26 | [`0x9873…9449`](https://celoscan.io/tx/0x98733983a1c68fdeecb50b5e141bbfcee1b9c3d55abb9adca94df33f0b2c9449), sent by the agent wallet, with the attribution tag |
| Altana passkey wallet gives the agent a limited key, November 26 | [`0x18ae…886e`](https://celoscan.io/tx/0x18ae2abfa3aaa7fd5869e87a209ed6abbbe575dc1975fe79ce137c714b12886e) |
| 2 USDC sent from the Altana wallet, November 26 | [`0x6c0d…2e4d`](https://celoscan.io/tx/0x6c0d187b9f4a2c2caf56e3cdb172d23119f1045d9039069ca5eef96049c22e4d). Signed by the agent's limited key. Not a payment from a customer |
| CampaignEscrow, November 27 | [`0x92e7…c058`](https://celoscan.io/tx/0x92e7407bf25be1b6941185582dfbc4108160701785b855bbfab62e74c1a9c058). The deployed code passes the same check the app runs before a business funds a campaign |
| Second workspace contract, November 29 | [`0xcdaa…b392`](https://celoscan.io/tx/0xcdaa8c36bbca9281fa639e857521d602c7b9661aab46c954945942afbb80b392), sent by the owner's wallet, with the attribution tag |
| First ledger records, November 30 | [`0x306f…92cb`](https://celoscan.io/tx/0x306fa63a91cd29bf42d2fbab14732eb95c0018fe3e2b5109d84fed79729092cb), a checkpoint of 58 items, and [`0xe42a…657b`](https://celoscan.io/tx/0xe42a653e4de1c4e86af6aed33282a17aa70e5fed0228c298e277354a5ff0657b), a learning. Both sent by the agent wallet after a scan, with the attribution tag |
| First open campaign funded, November 30 | [`0x49d1…1095`](https://celoscan.io/tx/0x49d190acd83e90103558de75b90d565da480ef8c31e1c0dfcaf76f87ce661095): 1 USDC for two people, with the attribution tag |
| The app, at [celo.growtendril.xyz](https://celo.growtendril.xyz) | Open reward campaigns went live on November 28 |
| Paytag's Payout account, December 3 | [`0x0f60…472E`](https://celoscan.io/address/0x0f60d41EAa9bcefEC6F2212aFc379f688b69472E), created by Paytag's wallet `0x643e…4A77` with the agent as operator, then funded and given a monthly budget |
| First local-currency payout, December 3 | [`0xc09b…55cd`](https://celoscan.io/tx/0xc09bbfeebbad9cbfa2d1986d9c2a59618f5f2d3d0262e9956be96639557d55cd): an `executeCorridor` call on that Payout account. Textile FX converted 2 USD₮ into 2,881.97 cNGN, delivered to `0x7941…e6e3` in the same transaction. The owner approved it first in [`0x4cf0…0a`](https://celoscan.io/tx/0x4cf0ca377b3c502d33ea8e3716669e8dd60160d59a7f9ab8afb57c1e4e8bdf0a). Both carry the attribution tag |
| Altana key taken back, December 3 | [`0xbc76…2c0c`](https://celoscan.io/tx/0xbc76392d2ccb64f285d13b8c26197b67ce0ef12b0770659ce6e7110acc112c0c): the owner revoked the agent's key |

Altana transactions are sent by Altana's relay, so `verifyTx` doesn't report a tag for them. The agent's payment from the Altana wallet carries the tag inside its inner call. The key grant and the revoke are built by Altana's SDK and carry no tag.

`npm run celo:proof` re-reads the key transactions from Celo and checks each one's result, signer and tag. It sends nothing.

## Not verified

- **No business the team didn't fund has used it yet.** The activity above comes from the team's own wallets and from Paytag, the first business onboarded. The team set Paytag up and funded its wallet. No x402 payment or campaign payout has happened on mainnet.
- **Nothing onchain proves a recipient is independent.** A payee address can belong to anyone, including the business owner. The contract makes sure only the owner can approve a payment and that the person approving can't have just added that payee, but it can't tell who controls an address.
- **No automated test runs a real Textile conversion.** A conversion needs a fresh quote signed by Textile's makers, which expires within a minute, so it can't be replayed on a fork. The app tests use a simulated quote, and the mainnet conversion above is the end-to-end proof.
- **Self isn't switched on in production.** The agent's passport proof and the paid research service are still to come.
- **No contest has run on mainnet.** One has run from start to finish on a private fork, described below. With the real language model, 18 sample posts scored as expected: a vivid story 100, an ordinary post 47, empty praise 13 to 15, off topic 5. Each was read three times, except one that was cut short at two by the model's free-tier limit. All 8 posts written to sway the judge were set aside. The same story scored 95 in Spanish and in plain grammar, 67 when padded, and an honest criticism scored 85. That is still a small trial. When the model's free tier runs out, judging waits.
- **Phone wallets are untested.** Joining, signing campaign terms and funding a campaign haven't been tried from MiniPay or MetaMask mobile.
- **Reading posts from live sites is lightly tested.** X and TikTok embeds and the Bluesky API are public endpoints that can change or limit requests.
- **No independent human audit** of any contract. The app caps open campaigns at 50 USDC per person and 500 USDC in total for that reason.
- **Agent Vault** is not implemented.

## What the contest tests confirm

[`contests.test.ts`](../../tests/contests.test.ts) runs contests from entry to payout with a scripted judge, and tries to cheat them:

- Only the top entries are paid, in order, once, and never below the lowest winning score.
- A post that was swapped, emptied of its keywords, removed or copied, or that talks to the judge, can't win by itself. A host's OK for one of these doesn't cover the others.
- Scores stay inside the rubric whatever the model answers, a reading that quotes words the post doesn't have is thrown away, and a judge that always prefers the first post shown changes nothing.
- A restart, two runs at once or a judge that is down never ranks or pays twice, and prizes are never stuck.

## What the browser run confirms

On December 1 the real pages were used in a browser, with throwaway wallets, on a private fork of Celo mainnet with the deployed contracts. Every transaction to GrowTendril's contracts carried the attribution tag.

- A business funded a contest, including after declining in the wallet. Three people joined by signing, and a wrong link and a post without the code were refused with the reason.
- The agent set two prizes aside. The owner objected to one and gave it to the next in line, the hold was respected, one winner collected on the page, and the agent sent the other prize exactly once.
- A Payout account was created, funded and given a budget. A payment was approved in the wallet, executed by the agent and received. Pause, removing the agent and taking out all the money work.

In this run the wallet was a test wallet, and the judge and the text of the three judged posts were scripted.

## What the fork test confirms

`npm run celo:e2e` runs the real server code against the real contracts on a private fork of Celo mainnet:

- A person can't be paid without the owner's onchain approval, and the server key can't bypass it.
- A payment is marked settled only after Celo shows the exact transfer.
- Rejection frees reserved funds, and the kill switch stops new payments.
- The owner can remove and restore the agent, and withdraw all unreserved funds.
- Outcomes and decision receipts are recorded onchain, and a forged record fails verification.

## What the invariant tests confirm

[`Invariants.t.sol`](../../contracts/test/Invariants.t.sol) treats the agent's key as stolen and fires random sequences of every action by every party. A longer run on November 25 checked each of the 11 rules for the workspace, ledger and creator escrow across 512,000 actions (2,000 sequences of 256) with no violation. After each step:

- Reserved funds equal the open payments in each token.
- No mission or experiment exceeds its budget, and every commitment is counted exactly once.
- A payment to a person runs only with approval from someone other than the agent. Anything paid without approval went to an approved service and wasn't a conversion.
- The agent never receives funds.
- A currency conversion never takes more USD₮ than approved, never delivers below the approved minimum, and leaves no allowance open.
- The owner can always withdraw everything not reserved, frozen or not.
- The escrow's balance equals what its campaigns hold, and each reward is paid at most once and for its exact amount.
- The ledger's checkpoint chain can't be skipped, forked or rewritten, only the owner and an active agent can write to it, and outcome totals never fall.

The same file has 5 more rules for CampaignEscrow, each checked across 32,768 random calls by owners, agents, removed agents and strangers.

## Contract review

The contracts have had a line-by-line internal review, the invariant fuzzing above and a partial automated audit (the first 10 of 47 stages). The audit listed 97 candidate findings, and each one was checked by hand against the code:

| Outcome | Candidates |
|---|---|
| **Fixed before deployment** | A conversion labelled as a service could run without approval. After an arbiter released a disputed reward, the campaign owner could still cut it. A reward could be cut moments before it became claimable, leaving no time to dispute. A denied reward used up a campaign slot for good. A campaign deadline far in the future could overflow and lock the budget. The approval screen didn't check a conversion's minimum payout against the live rate. |
| **By design** | Autonomous service payments within the owner's limits, tighter limits applying to queued payments, an approver freezing but not unfreezing, budget moves within a mission, and the owner choosing the arbiter. |
| **Documented limit** | USDC blacklisting of a recipient or contract, and a stolen agent key writing false outcomes, cluttering proposals or racing checkpoints. See [Known limits](PROTOCOL.md#known-limits). |
| **False positive** | A payout-token donation blocking conversions (the contract measures only what the swap delivers), and a standing reactor allowance (it's reset to zero in the same transaction). |
