# Deployment guide

How to run your own copy of GrowTendril on Celo mainnet: the contracts, the app, the agent's identity and the optional integrations.

Run every command from the project root. Steps marked **Real money** send a transaction on Celo mainnet and can't be undone.

## 1. Check the code

```sh
npm ci
npm run typecheck
npm test
cd contracts && forge test --no-match-contract Fork && cd ..
npm run celo:e2e
npm run celo:deploy -- --rehearse
```

None of these sends a real transaction. The last two need `anvil` from Foundry and use a private fork of Celo mainnet. The contracts can't be changed after deployment, so finish any contract change first and run everything again.

## 2. Create two wallets

Use new wallets only. Create each with `cast wallet new`, and keep a backup of both keys offline.

| Wallet | Variable | Where it lives | Fund it with |
|---|---|---|---|
| Deployer | `CELO_DEPLOYER_PRIVATE_KEY` | Local `.env` only | About 2.4 CELO |
| Agent | `CELO_AGENT_PRIVATE_KEY` | Local `.env` and the hosting dashboard | 1 to 2 CELO, plus a few USDC if it will buy research |

Each agent transaction costs about 0.04 CELO. Set your issued attribution tag as `CELO_ATTRIBUTION_CODE`: the app won't sign without one.

## 3. Deploy the contracts (Real money)

```sh
npm run celo:deploy
npm run celo:deploy -- --broadcast --confirm-mainnet
```

The first command only reports the cost and whether everything is ready. The second one deploys. It tags every transaction, reads each contract's settings back from the chain, and publishes the source to Sourcify. If it stops partway, run it again: it resumes from [`contracts/deployments/celo-mainnet.json`](../../contracts/deployments/celo-mainnet.json).

To also publish the source on Celoscan, set `ETHERSCAN_API_KEY` before deploying. To retry verification without redeploying, run `npm run celo:deploy -- --verify`.

Copy the printed addresses into `.env` as `CELO_GROWTH_FACTORY`, `CELO_GROWTH_LEDGER`, `CELO_REWARDS_ESCROW` and `CELO_CAMPAIGN_ESCROW`.

## 4. Host the app

1. Create a service from the [`Dockerfile`](../../Dockerfile) and a new PostgreSQL database. Migrations run on first database access.
2. Set the production variables listed in [`.env.example`](../../.env.example): at least `DATABASE_URL`, `APP_URL`, a random `SESSION_SECRET` of 32 characters or more, and a random 32-byte `ENCRYPTION_KEY`.
3. Upload the other settings. This never uploads a private key:

   ```sh
   npm run celo:env:push -- --dry-run
   npm run celo:env:push
   ```

4. Add `CELO_AGENT_PRIVATE_KEY` in the hosting dashboard yourself.
5. For Google sign-in, add the redirect URI `<APP_URL>/api/auth/google/callback`.
6. Sign up, create a workspace, copy its ID from **Payout account → Technical details**, and set it as `CELO_AGENT_PROJECT_ID`. The agent's own wallet works only for that workspace.

`/api/health` reports whether the database is available and which integrations are configured. Run one web process per agent key, because transaction numbers are coordinated inside that process.

## 5. Register the agent (Real money)

The agent's public metadata is served at `/.well-known/agent-registration.json`.

```sh
npm run celo:register
npm run celo:register -- --submit
```

The first command is a preview. The second sends a tagged ERC-8004 registration from the agent wallet. Set the printed ID as `CELO_AGENT_ID` and restart. If the receipt is slow, look up the transaction hash instead of registering again.

## 6. Verify the agent with Self

Complete [Self Agent ID](https://docs.self.xyz/docs/agent-id/overview/) on mainnet for the **same agent wallet**. A person must do the passport proof. Then set `SELF_AGENT_ENABLED=1` and check readiness:

```sh
npm run doctor -- --role=web,buyer
```

It only reads, names every missing item, and exits with an error until everything required is in place.

## 7. Run the paid research service (optional)

`services/signals-api` sells research to other agents over x402. It checks the caller's Self identity before it offers a price, and the payer must be that same identity.

1. Get `X402_API_KEY` from the [Celo x402 dashboard](https://x402.celo.org), and set `SIGNALS_SELLER_ADDRESS` to the address that receives USDC.
2. Deploy this repository as a second service with the start command `npm run signals`, the health check path `/`, and port `SIGNALS_API_PORT` (default 4021). It doesn't need the agent's key.
3. On the web service, set `SIGNALS_PUBLIC_URL` to the service's HTTPS address and `CELO_RESEARCH_URLS` to the endpoints the agent may buy from, such as `https://YOUR-HOST/v1/company-intel`.
4. Run `npm run doctor -- --role=seller` there.

Company research costs 0.0025 USDC a request and narrative research 0.00125 USDC. A request that finds no evidence returns 503 and isn't charged. Run one copy of this service, because replay and rate limits are kept in its memory.

## 8. Turn on local-currency payouts

Conversions sell USD₮ through Textile FX, and each one needs the owner's approval. They need two things:

- **`TEXTILE_API_KEY`**, a partner key from [Textile](https://app.textilecredit.com). Textile quotes a contract wallet only when the request carries one. Without it the payment stops and no funds move.
- **USD₮ in the workspace contract.** Add it from the Payout account page.

GrowTendril adds the attribution tag itself and never asks Textile to add one, with or without a key. Textile's own tag would end the transaction with Textile's account codes, and only the last tag is read.

## 9. Altana passkey wallets

No server setup is needed. The owner creates the wallet with a passkey, funds it, and gives the agent a capped, expiring key on the Payout account page.

Altana's relay has no place for a transaction-level tag, so GrowTendril adds the tag to each inner call. `verifyTx` from `@celo/attribution-tags` reads only the outer calldata and doesn't report a tag for these transactions. Transactions sent by the agent's server wallet carry the tag in the outer calldata.

## If something goes wrong

| Problem | What to do |
|---|---|
| Stop all agent payments | On **Payout account**, pause all payments. This freezes the workspace contract. |
| The agent key leaked | Pause all payments, then **Remove GrowTendril's access**, then take out your USDC and USD₮. Do this before changing the key on the server, because the button acts on the agent address the app currently uses. The leaked key can't approve payments to people or withdraw. In open campaigns, also remove GrowTendril's permission and object to any reward you don't recognize during its 3-day hold. |
| A payment is flagged for review | Don't pay again. Check the wallet's history on Celoscan first, because the first payment may have landed. |
| A contract has a bug | There is no upgrade. Pause, take the money out, fix it, deploy new contracts and point the app at them. |
