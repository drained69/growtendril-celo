# GrowTendril walkthrough

This page shows how a business uses GrowTendril on Celo mainnet, step by step, and links each step to its real transaction. Every hash below can be opened on a block explorer.

**Live app:** [celo.growtendril.xyz](https://celo.growtendril.xyz) · **Code:** [github.com/drained69/growtendril-celo](https://github.com/drained69/growtendril-celo)

| | |
|---|---|
| **Agent wallet** (the address Loops scores) | [`0xb630A602711b56B2b7AAfD0535E55a83387C7627`](https://celoscan.io/address/0xb630A602711b56B2b7AAfD0535E55a83387C7627) |
| **ERC-8004 agent ID** | [`10149`](https://celo.blockscout.com/tx/0x98733983a1c68fdeecb50b5e141bbfcee1b9c3d55abb9adca94df33f0b2c9449) on the Identity Registry `0x8004…a432` · [metadata](https://celo.growtendril.xyz/.well-known/agent-registration.json) |
| **Attribution tag** | `celo_bcac2d372bd6` |
| **First workspace contract** | [`0x5f904e5647211c854dc48fd4fa5716faa048ec0c`](https://celoscan.io/address/0x5f904e5647211c854dc48fd4fa5716faa048ec0c) |
| **Network** | Celo mainnet, chain ID 42220 |

---

## Real transactions on Celo mainnet

**These transactions come from the team's own wallets.** They show the product working on mainnet. None of them is a payment to, or from, someone outside the team.

| # | What happened | Signed by | Transaction | Attribution tag |
|---|---|---|---|---|
| 1 | `OutcomeRewardsEscrow` deployed | Deployer | [`0x0ce7…9465`](https://celoscan.io/tx/0x0ce72401a474a6a8abea18126ff8211796237e72be7e40b523711f3d11f59465) | ✅ `celo_bcac2d372bd6` |
| 2 | `GrowthFactory` deployed (creates the `GrowthWorkspace` template) | Deployer | [`0xac1c…17b2e8`](https://celoscan.io/tx/0xac1c864b12dcb863b9b57b4db13bb3b387c7bfd2e9f0854cfa4934592a17b2e8) | ✅ `celo_bcac2d372bd6` |
| 3 | `GrowthLedger` deployed | Deployer | [`0xe149…c806`](https://celoscan.io/tx/0xe149664a6d0042972ab4e9d28c2afa0cd1827abc866d1b87842e9bb1bdfec806) | ✅ `celo_bcac2d372bd6` |
| 4 | The team creates its own workspace contract, as a business owner would | Team wallet `0xdDE7…133e` | [`0xb09a…9578`](https://celoscan.io/tx/0xb09a20f8b503681b13369419c517e3cf2c9cbd3aa4eb68bc2464969b71df9578) | ✅ `celo_bcac2d372bd6` |
| 5 | The agent registers its ERC-8004 identity (agent #10149) | Agent wallet `0xb630…7627` | [`0x9873…9449`](https://celoscan.io/tx/0x98733983a1c68fdeecb50b5e141bbfcee1b9c3d55abb9adca94df33f0b2c9449) | ✅ `celo_bcac2d372bd6` |
| 6 | The owner's Altana passkey wallet grants a limited agent key: spend caps per token and period, and an allowlist of callable functions | Altana wallet `0xfb31…0958`, via the Altana relay | [`0x18ae…886e`](https://celoscan.io/tx/0x18ae2abfa3aaa7fd5869e87a209ed6abbbe575dc1975fe79ce137c714b12886e) | Relayed. The tag is not in the relay's outer calldata |
| 7 | Test payment of 2 USDC from the Altana wallet to the team's own wallet [`0x8C6e…F54F`](https://celoscan.io/address/0x8C6eE34413f0c7D472Ab157fbED84De1234EF54F), which later funded the team's reward campaign | The agent's limited key on Altana wallet `0xfb31…0958`, via the Altana relay | [`0x6c0d…2e4d`](https://celoscan.io/tx/0x6c0d187b9f4a2c2caf56e3cdb172d23119f1045d9039069ca5eef96049c22e4d) | Relayed. The tag is not in the relay's outer calldata |

All four contracts are source-verified on [Sourcify](https://sourcify.dev). The [deployment record](../../contracts/deployments/celo-mainnet.json) lists every deployment hash and a fingerprint of the deployed source.

### Check the tags yourself

```bash
npm install viem @celo/attribution-tags
```

```js
// check-tag.mjs: run with `node check-tag.mjs <tx-hash>`
import { createPublicClient, http } from "viem";
import { celo } from "viem/chains";
import { verifyTx } from "@celo/attribution-tags";

const client = createPublicClient({ chain: celo, transport: http("https://forno.celo.org") });
console.log(await verifyTx({ client, hash: process.argv[2] }));
// Rows 1-5 print: { codes: [ 'celo_bcac2d372bd6' ], schemaId: 0 }
```

---

## How a business uses GrowTendril

### 1. Sign up

Go to [celo.growtendril.xyz](https://celo.growtendril.xyz). Paste the business's website, or click **Start free**.

![GrowTendril landing page](walkthrough/01-landing.png)

Create the workspace with Google or with a name, email and password. Email accounts confirm the address with a 6-digit code.

![Create your workspace](walkthrough/02-signup.png)

### 2. The agent finds customers and creators

GrowTendril reads the business's public pages, then searches Reddit, Bluesky, YouTube, Hacker News, GitHub, X and RSS for people asking for what it sells. Each match gets a score, and every score links back to the post it came from. The agent also ranks creators the customers already follow. Nothing is paid at this stage.

![Customers ranked by buying intent, with a payment waiting for approval](walkthrough/03-scan-results.png)

*Product tour from the landing page, with sample data.*

![How a scan works: find the clue, check the evidence, ask before spending](walkthrough/04-how-a-scan-works.png)

*Product tour from the landing page, with sample data.*

### 3. Set the spending rules

The owner sets a goal, a monthly budget, the largest single payment and what the agent may do alone. Payments to people always ask first. A payment over a limit is blocked, not queued.

![Spending rules: one payment blocked by a limit, one waiting for approval](walkthrough/05-spending-rules.png)

*Product tour from the landing page, with sample data.*

### 4. Create the workspace contract

On **Wallet**, the owner connects their own wallet (not the agent's) and clicks **Create workspace contract**. The contract holds the business's USDC and USD₮, the rules and the kill switch. The agent is added only as a limited operator. Then:

1. **Publish your spending rules**: the limits from step 3 are written into the contract.
2. **Deposit funds**: send USDC, or USD₮ for local-currency payouts, into the contract.
3. **Publish mission**: the mission's budget becomes a hard cap onchain.

Real transaction ([row 4](#real-transactions-on-celo-mainnet)): the owner wallet calls `createWorkspace` on the factory.

![createWorkspace transaction on Celo mainnet](walkthrough/tx-create-workspace.png)

### 5. The agent has a public identity

The agent is registered on ERC-8004, so anyone can look up who operates it and what it does. Its metadata is served at [`/.well-known/agent-registration.json`](https://celo.growtendril.xyz/.well-known/agent-registration.json).

Real transaction ([row 5](#real-transactions-on-celo-mainnet)): the agent wallet mints ERC-8004 identity #10149.

![ERC-8004 registration of agent 10149](walkthrough/tx-erc8004-register.png)

### 6. Optional: an Altana passkey wallet with a limited agent key

Instead of a browser wallet, the owner can click **Create wallet with passkey**, fund it, then click **Grant limited agent key**. The grant sets a spend cap per token for each day, week or month, an expiry, and the only contract functions the agent may call. **Revoke agent access** removes the key at any time.

Real transaction ([row 6](#real-transactions-on-celo-mainnet)): the wallet authorizes the agent key and sets its spend limits and allowed calls.

![Altana wallet authorizing a limited agent key](walkthrough/tx-altana-grant.png)

Real transaction ([row 7](#real-transactions-on-celo-mainnet)): a test payment of 2 USDC from that wallet, signed by the agent's limited key. The recipient is the team's own wallet, so this shows the key working within its limits. It isn't a payment to a customer or creator.

![2 USDC test payment from the Altana wallet to the team's own wallet](walkthrough/tx-altana-payout.png)

### 7. Approve a payment

When the agent wants to pay a person, such as a creator for a review video, the payment appears in **Approvals**. It shows who gets paid, how much, why, and which rules passed. The owner checks the amount and recipient in their own wallet, then clicks **Approve & execute**.

- **USDC or USD₮**: the contract pays the recipient directly.
- **Local currency** (cNGN, IDRX, wARS, wBRL, wMXN or wCOP): the contract converts USD₮ through Textile FX and delivers it in the same transaction. It refuses a quote that pays less than the minimum the owner approved.

The app marks a payment settled only after Celo shows the exact transfer.

### 8. Every payment leaves a receipt

Each payment gets a receipt: who was paid, how much, who approved it, and what happened afterwards. Receipts are hashed and committed to the `GrowthLedger` contract, so anyone can check that a record was not changed later.

![A payment receipt](walkthrough/06-payment-receipt.png)

*Product tour from the landing page, with sample data.*

### 9. Stop or leave at any time

On **Wallet**, the owner can:

- **Freeze onchain**: stops every agent payment at once. **Resume spending** turns them back on.
- **Remove agent**: takes the agent off the contract.
- **Withdraw**: moves unreserved USDC and USD₮ back to the owner, even while frozen.

The agent key cannot approve its own payments, exceed a limit or withdraw, even if it is stolen. The contracts have no admin, upgrade or pause key, so GrowTendril cannot change a business's rules either.

---

## Where to look in the code

| Step | Code |
|---|---|
| Spending rules and approval | [`GrowthWorkspace.propose`](../../contracts/src/protocol/GrowthWorkspace.sol#L219) · [`_needsHuman`](../../contracts/src/protocol/GrowthWorkspace.sol#L256) · [`approve`](../../contracts/src/protocol/GrowthWorkspace.sol#L267) |
| Local-currency payout | [`executeCorridor`](../../contracts/src/protocol/GrowthWorkspace.sol#L336) · [`textile.ts`](../../src/server/integrations/celo/textile.ts) |
| Owner exit | [`withdraw`](../../contracts/src/protocol/GrowthWorkspace.sol#L355) |
| Receipts ledger | [`GrowthLedger`](../../contracts/src/protocol/GrowthLedger.sol) |
| Attribution tag on agent transactions | [`attributionSuffix`](../../src/server/integrations/celo/client.ts#L8) |
| ERC-8004 registration | [`celo-register.ts`](../../scripts/celo-register.ts) |
| Altana agent key | [`altana.ts`](../../src/server/integrations/celo/altana.ts) |
| Wallet screen | [`workspace-contract.tsx`](../../src/components/features/wallet/workspace-contract.tsx) · [`altana-wallet.tsx`](../../src/components/features/wallet/altana-wallet.tsx) |
