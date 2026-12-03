/**
 * Re-reads GrowTendril's key mainnet transactions from Celo and checks each one: that it succeeded,
 * who signed it, that it carries the attribution tag, and what it did. Read-only: it sends nothing.
 *
 *   npm run celo:proof
 */
import { createPublicClient, formatUnits, http, parseAbi, parseEventLogs, toFunctionSelector, type Hash, type Log } from "viem";
import { verifyTx } from "@celo/attribution-tags";

const CODE = "celo_bcac2d372bd6";
// Forno keeps only recent receipts, so older transactions are read from an archive node.
const clients = [process.env.CELO_MAINNET_RPC || "https://forno.celo.org", "https://rpc.ankr.com/celo"]
  .map((url) => createPublicClient({ transport: http(url, { timeout: 30_000, retryCount: 2 }) }));
async function read(hash: Hash) {
  for (const client of clients) {
    try { const [tx, receipt] = await Promise.all([client.getTransaction({ hash }), client.getTransactionReceipt({ hash })]); return { client, tx, receipt }; }
    catch { /* try the next node */ }
  }
  throw new Error(`No Celo node returned ${hash}`);
}

const AGENT = "0xb630A602711b56B2b7AAfD0535E55a83387C7627";
const PAYTAG = "0x643e5daF8d2C0E6904A8091Ef0CA8917c4454A77";
const PAYTAG_ACCOUNT = "0x0f60d41EAa9bcefEC6F2212aFc379f688b69472E";
const ALTANA_WALLET = "0xfb319F53167F09eAAaEce30Bab85E81BB8Ed0958";
const CNGN = "0xF6829D7393dAe24509eb1E52eE8e572e2E271a4f";
const USDT = "0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e";
const REACTOR = "0xa9AA0a64769cBed4d3B1Ceb4Df01CdE915C235b3";
const CREATOR = "0x794141DdbA518F79fea86866Fdce2652278ee6e3";

const erc20 = parseAbi(["event Transfer(address indexed from, address indexed to, uint256 value)"]);
const workspace = parseAbi(["event IntentApproved(bytes32 indexed id, address indexed approver)", "event IntentExecuted(bytes32 indexed id, uint256 spent, uint256 delivered)"]);
const altana = parseAbi(["event Revoked(bytes32 keyHash)"]);
const same = (a?: string | null, b?: string | null) => !!a && !!b && a.toLowerCase() === b.toLowerCase();
const transfers = (logs: Log[], token: string) => parseEventLogs({ abi: erc20, logs: logs.filter((l) => same(l.address, token)), strict: false });

interface Proof { what: string; hash: Hash; signer: string; tagged: boolean; check?: (logs: Log[], input: string) => string | null }
const PROOFS: Proof[] = [
  { what: "ERC-8004 registration, agent #10149", hash: "0x98733983a1c68fdeecb50b5e141bbfcee1b9c3d55abb9adca94df33f0b2c9449", signer: AGENT, tagged: true },
  { what: "Paytag creates its Payout account", hash: "0x32e55e9857309d3f12b1cc47a601123b4593a95a659d32d2a3ee852fdf2cd8b0", signer: PAYTAG, tagged: true },
  { what: "Paytag approves the naira payment", hash: "0x4cf0ca377b3c502d33ea8e3716669e8dd60160d59a7f9ab8afb57c1e4e8bdf0a", signer: PAYTAG, tagged: true,
    check: (logs) => parseEventLogs({ abi: workspace, logs: logs.filter((l) => same(l.address, PAYTAG_ACCOUNT)), eventName: "IntentApproved", strict: false }).length ? null : "no IntentApproved on the Payout account" },
  { what: "Textile FX conversion, USD₮ to cNGN, delivered", hash: "0xc09bbfeebbad9cbfa2d1986d9c2a59618f5f2d3d0262e9956be96639557d55cd", signer: AGENT, tagged: true,
    check: (logs, input) => {
      if (!input.startsWith(toFunctionSelector("executeCorridor(bytes32,bytes)"))) return "not an executeCorridor call";
      if (!logs.some((l) => same(l.address, REACTOR))) return "Textile's settlement contract did not take part";
      const spent = transfers(logs, USDT).filter((t) => same(t.args.from, PAYTAG_ACCOUNT)).reduce((n, t) => n + (t.args.value ?? 0n), 0n);
      const got = transfers(logs, CNGN).filter((t) => same(t.args.to, CREATOR)).reduce((n, t) => n + (t.args.value ?? 0n), 0n);
      if (!got) return "no cNGN reached the creator";
      console.log(`      ${formatUnits(spent, 6)} USD₮ from the Payout account, ${formatUnits(got, 6)} cNGN to ${CREATOR}`);
      return null;
    } },
  { what: "Altana key granted to the agent", hash: "0x18ae2abfa3aaa7fd5869e87a209ed6abbbe575dc1975fe79ce137c714b12886e", signer: "relay", tagged: false },
  { what: "Altana key taken back by the owner", hash: "0xbc76392d2ccb64f285d13b8c26197b67ce0ef12b0770659ce6e7110acc112c0c", signer: "relay", tagged: false,
    check: (logs) => parseEventLogs({ abi: altana, logs: logs.filter((l) => same(l.address, ALTANA_WALLET)), strict: false }).length ? null : "no Revoked event on the Altana wallet" },
];

let failed = 0;
for (const p of PROOFS) {
  const { client, tx, receipt } = await read(p.hash);
  const problems: string[] = [];
  if (receipt.status !== "success") problems.push("reverted");
  if (p.signer !== "relay" && !same(tx.from, p.signer)) problems.push(`signed by ${tx.from}`);
  let tag = "sent by Altana's relay, so there is no outer tag to read";
  if (p.tagged) {
    const found = await verifyTx({ client, hash: p.hash, chainId: 42220 } as Parameters<typeof verifyTx>[0]).catch(() => null);
    tag = found?.codes?.includes(CODE) ? `tag ${CODE}` : "NO TAG";
    if (tag === "NO TAG") problems.push("missing attribution tag");
  }
  const extra = p.check?.(receipt.logs, tx.input);
  if (extra) problems.push(extra);
  failed += problems.length ? 1 : 0;
  console.log(`${problems.length ? "FAIL" : "ok  "}  ${p.what}  (${tag})\n      https://celoscan.io/tx/${p.hash}${problems.length ? `\n      ${problems.join("; ")}` : ""}`);
}
console.log(failed ? `\n${failed} of ${PROOFS.length} checks failed` : `\nAll ${PROOFS.length} transactions check out on Celo mainnet.`);
process.exit(failed ? 1 : 0);
