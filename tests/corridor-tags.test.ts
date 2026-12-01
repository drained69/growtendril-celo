import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { verifyTx, toDataSuffix } from "@celo/attribution-tags";
import { concat, decodeFunctionData, erc20Abi, keccak256, pad, parseAbi, parseTransaction, toHex, type Address, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import type { DB } from "@/server/db/client";
import { PAYOUT_TOKENS, TEXTILE_REACTOR, USDT } from "@/server/integrations/celo/corridors";

/**
 * Every local-currency payout must reach Celo with our attribution tag and no other: an untagged or
 * mis-tagged transaction can't be credited later. These run the real wallet clients and read the signed
 * bytes back with the same library Celo uses, against a stand-in for Textile that follows its docs.
 */
process.env.PGLITE_DIR = "memory://";
const OURS = "celo_test1";
const key = generatePrivateKey();
const AGENT = privateKeyToAccount(key).address;
const CREATOR = "0x2222222222222222222222222222222222222222";
const MAKER = "0x3333333333333333333333333333333333333333";
const CNGN = PAYOUT_TOKENS.cNGN.address;
const SWAP: Hex = `0xdeadbeef${"ab".repeat(96)}`;
const WORKSPACE = parseAbi(["function executeCorridor(bytes32 id, bytes swapData)"]);
const TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const log = (address: string, from: string, to: string, value: bigint) => ({address, topics: [TOPIC, pad(from as Hex), pad(to as Hex)], data: toHex(value, {size: 32})});

const chain = vi.hoisted(() => ({receipts: new Map<string, unknown>(), sent: [] as {to: string; data: string}[], altana: [] as {to: string; data: string}[], vault: [] as string[], allowance: 0n}));
const textile = {tag: "as documented" as "as documented" | "always, without ours", requests: [] as Record<string, unknown>[], expiresIn: 30_000};

vi.mock("@/server/integrations/email", () => ({sendEmail: vi.fn(async () => undefined), emailConfigured: () => false}));
vi.mock("@/server/integrations/celo/client", async (original) => ({
  ...await original<typeof import("@/server/integrations/celo/client")>(),
  assertCeloMainnet: async () => {},
  publicClient: () => ({
    readContract: async ({functionName}: {functionName: string}) => functionName === "balanceOf" ? 10_000_000n : chain.allowance,
    waitForTransactionReceipt: async ({hash}: {hash: string}) => chain.receipts.get(hash),
    getTransactionReceipt: async ({hash}: {hash: string}) => chain.receipts.get(hash),
  }),
}));
vi.mock("@/server/integrations/celo/altana", async (original) => ({
  ...await original<typeof import("@/server/integrations/celo/altana")>(),
  altanaExecute: async (_db: unknown, _project: string, calls: {to: string; data: string}[]) => { chain.altana.push(...calls); return {txHash: `0x${"a1".repeat(32)}`, state: "pending"}; },
}));
vi.mock("@/server/integrations/celo/protocol", async (original) => ({
  ...await original<typeof import("@/server/integrations/celo/protocol")>(),
  vaultMinPayout: async () => 0n,
  executeVaultCorridor: async (_db: unknown, _tx: unknown, swapData: Hex) => {
    chain.vault.push(swapData);
    const {operatorWalletClient} = await import("@/server/integrations/celo/client");
    return operatorWalletClient().writeContract({address: WALLET, abi: WORKSPACE, functionName: "executeCorridor", args: [`0x${"01".repeat(32)}`, swapData]});
  },
}));
const WALLET: Address = "0x1111111111111111111111111111111111111111";

/** https://fx-docs.textilecredit.com/api/v2/rfq.html#attribution-tag */
function quote(body: Record<string, unknown>) {
  textile.requests.push(body);
  const suffix = textile.tag === "always, without ours" ? toDataSuffix(["textile_api", "tp_acct"])
    : body.includeAttribution === true ? toDataSuffix(["textile_api", "tp_acct", ...(body.builderCodes as string[] ?? [])]) : null;
  return {rfqId: "rfq_1", claimToken: "rfqc_1", status: "quoted", ...(suffix ? {attributionSuffix: suffix} : {}),
    quote: {sellAmount: "10000000", buyAmount: "15000000000", feeAmount: "1000", takerPays: "10000000", rateRay: "1", expiresAt: new Date(Date.now() + textile.expiresIn).toISOString(), reactor: TEXTILE_REACTOR, taker: body.taker},
    transactions: {swap: {to: TEXTILE_REACTOR, data: suffix ? concat([SWAP, suffix]) : SWAP, value: "0", chainId: 42220}}};
}
function rpc({method, params}: {method: string; params: unknown[]}) {
  if (method === "eth_chainId") return "0xa4ec";
  if (method === "eth_getTransactionCount") return toHex(chain.sent.length);
  if (method === "eth_estimateGas") return "0x30d40";
  if (method === "eth_gasPrice" || method === "eth_maxPriorityFeePerGas") return "0x1";
  if (method === "eth_getBlockByNumber") return {number: "0x1", baseFeePerGas: "0x1", timestamp: "0x1", gasLimit: "0x1c9c380", transactions: []};
  if (method !== "eth_sendRawTransaction") return undefined;
  const raw = params[0] as Hex, t = parseTransaction(raw), hash = keccak256(raw), data = t.data!;
  chain.sent.push({to: t.to!.toLowerCase(), data});
  const logs = t.to!.toLowerCase() === TEXTILE_REACTOR.toLowerCase() ? [log(USDT.address, AGENT, MAKER, 10_000_000n), log(CNGN, MAKER, AGENT, 15_000_000_000n)]
    : t.to!.toLowerCase() === CNGN.toLowerCase() ? (({args}) => [log(CNGN, AGENT, args![0] as string, args![1] as bigint)])(decodeFunctionData({abi: erc20Abi, data})) : [];
  chain.receipts.set(hash, {status: "success", logs});
  return hash;
}
/** What Celo credits: the codes in the last tag of a transaction's calldata. */
const credited = async (data: string) => (await verifyTx({client: {getTransaction: async () => ({input: data})}, hash: `0x${"0".repeat(64)}`}))?.codes ?? null;
const tagsIn = (data: string) => data.split("8021".repeat(8)).length - 1;
const toReactor = (calls: {to: string; data: string}[]) => calls.filter((c) => c.to.toLowerCase() === TEXTILE_REACTOR.toLowerCase());

describe("attribution tags on local-currency payouts", () => {
  let db: DB, s: typeof import("@/server/db/schema"), pay: typeof import("@/server/domain/agent/corridor-payout"), ledger: typeof import("@/server/domain/agent/ledger"), n = 0;
  const wallets: Record<string, typeof import("@/server/db/schema").wallets.$inferSelect> = {};
  beforeAll(async () => {
    Object.assign(process.env, {CELO_ATTRIBUTION_CODE: OURS, CELO_AGENT_PRIVATE_KEY: key, CELO_AGENT_PROJECT_ID: "celo_eoa"});
    const client = await import("@/server/db/client");
    db = await client.getDb(); s = client.schema;
    pay = await import("@/server/domain/agent/corridor-payout"); ledger = await import("@/server/domain/agent/ledger");
    await db.insert(s.users).values({id: "u", email: "owner@example.test", name: "Owner", passwordHash: "x"});
    for (const [provider, address] of [["celo_eoa", AGENT], ["altana", "0x4444444444444444444444444444444444444444"], ["growth_vault", WALLET]]) {
      await db.insert(s.projects).values({id: provider, ownerId: "u", name: provider, webhookSecret: "x"});
      [wallets[provider]] = await db.insert(s.wallets).values({id: provider, projectId: provider, provider, address, blockchain: "CELO", status: "ACTIVE", dataMode: "LIVE"}).returning();
    }
  });
  beforeEach(() => {
    Object.assign(chain, {sent: [], altana: [], vault: [], allowance: 0n}); chain.receipts.clear();
    Object.assign(textile, {tag: "as documented", requests: [], expiresIn: 30_000});
    process.env.TEXTILE_API_KEY = "test-partner-key";
    vi.stubGlobal("fetch", vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const target = String(url instanceof Request ? url.url : url), body = JSON.parse(String(init?.body ?? await (url as Request).text()));
      if (target.includes("textilecredit.com")) return new Response(JSON.stringify({data: target.endsWith("/submit") ? {} : quote(body)}), {status: 200});
      const answer = (r: {id: number; method: string; params: unknown[]}) => { const result = rpc(r); return result === undefined ? {jsonrpc: "2.0", id: r.id, error: {code: -32601, message: "method not found"}} : {jsonrpc: "2.0", id: r.id, result}; };
      return new Response(JSON.stringify(Array.isArray(body) ? body.map(answer) : answer(body)), {status: 200, headers: {"Content-Type": "application/json"}});
    }));
  });
  afterEach(() => { vi.unstubAllGlobals(); delete process.env.TEXTILE_API_KEY; });

  const payout = async (provider: string) => {
    const {recordDecision} = await import("@/server/domain/agent/decisions");
    const decision = await recordDecision(db, {projectId: provider, agent: "operator", kind: "send_payment", action: {}, rationale: "test", status: "approved", dataMode: "LIVE"});
    const {tx} = await ledger.createTransaction(db, {projectId: provider, walletId: provider, decisionId: decision.id, kind: "send", rail: "textile_corridor", budgetCategory: "kol", amountMicro: 10_000_000, chain: "Celo", recipient: CREATOR, payoutToken: "cNGN", idempotencyKey: `tags-${++n}`, dataMode: "LIVE"});
    await ledger.transition(db, tx.id, "AUTHORIZED"); await ledger.transition(db, tx.id, "EXECUTING");
    return pay.executeCorridorPayout(db, tx, wallets[provider]);
  };

  describe.each([["with a Textile key", "test-partner-key"], ["without a Textile key", ""]])("%s", (_name, textileKey) => {
    it("tags every transaction the agent's own wallet signs, once, as ours", async () => {
      process.env.TEXTILE_API_KEY = textileKey;
      expect((await payout("celo_eoa")).state).toBe("SETTLED");
      expect(chain.sent).toHaveLength(3); // approve, convert, deliver
      for (const t of chain.sent) { expect(await credited(t.data)).toEqual([OURS]); expect(tagsIn(t.data)).toBe(1); }
      expect(toReactor(chain.sent)[0].data).toBe(concat([SWAP, toDataSuffix(OURS)]));
    });
  });
  it("tags each call in a passkey wallet's batch, once, as ours", async () => {
    await payout("altana");
    expect(chain.altana).toHaveLength(3);
    for (const c of chain.altana) { expect(await credited(c.data)).toEqual([OURS]); expect(tagsIn(c.data)).toBe(1); }
    expect(toReactor(chain.altana)[0].data).toBe(concat([SWAP, toDataSuffix(OURS)]));
  });
  it("gives a Payout account Textile's exact swap data and tags the outer transaction as ours", async () => {
    await payout("growth_vault");
    expect(chain.vault).toEqual([SWAP]);
    expect(chain.sent).toHaveLength(1);
    expect(await credited(chain.sent[0].data)).toEqual([OURS]);
    expect(tagsIn(chain.sent[0].data)).toBe(1);
  });
  it.each(["celo_eoa", "altana", "growth_vault"])("never asks Textile to add a tag (%s)", async (provider) => {
    await payout(provider);
    expect(textile.requests.length).toBeGreaterThan(0);
    for (const r of textile.requests) { expect(r).not.toHaveProperty("includeAttribution"); expect(r).not.toHaveProperty("builderCodes"); }
  });
  it("keeps the tag when an expired quote is asked for again", async () => {
    // The approval takes longer to confirm than the first quote lasts.
    const read = chain.receipts.get.bind(chain.receipts);
    vi.spyOn(chain.receipts, "get").mockImplementation((h) => { if (chain.sent.length === 1) vi.setSystemTime(Date.now() + textile.expiresIn); return read(h); });
    vi.useFakeTimers({toFake: ["Date"]});
    try { await payout("celo_eoa"); } finally { vi.useRealTimers(); vi.restoreAllMocks(); }
    expect(textile.requests).toHaveLength(2);
    expect(toReactor(chain.sent)[0].data).toBe(concat([SWAP, toDataSuffix(OURS)]));
  });
  describe("if Textile adds its own tag without being asked, and leaves ours out", () => {
    beforeEach(() => { textile.tag = "always, without ours"; });
    it("still credits the agent wallet's conversion to us", async () => { await payout("celo_eoa"); expect(await credited(toReactor(chain.sent)[0].data)).toEqual([OURS]); });
    it("still credits the passkey wallet's conversion to us", async () => { await payout("altana"); expect(await credited(toReactor(chain.altana)[0].data)).toEqual([OURS]); });
    it("still credits the Payout account's conversion to us", async () => { await payout("growth_vault"); expect(await credited(chain.sent[0].data)).toEqual([OURS]); });
  });
});
