import { afterEach, describe, expect, it, vi } from "vitest";
import { erc20Abi, type Abi } from "viem";
import { assertPinned, chooseWallet, pinnedProvider, pinWallet, sendWithPermission, setWalletPicker, WalletActionError, type Pinned } from "@/lib/wallet-connect";
import { walletSendOutcome } from "@/lib/payment-attempt";
import { fundingErrorNote, type FundingStage } from "@/lib/open-funding";
import type { BrowserWallet } from "@/lib/wallet-sign";

const A = "0x1111111111111111111111111111111111111111", B = "0x2222222222222222222222222222222222222222", LOWER = "0xaece94133717009bc7573da1199f7aa865b34435";
const HASH = `0x${"ab".repeat(32)}`;
const err = (code: number, message = "wallet") => Object.assign(new Error(message), { code });
type Tx = { from: string; to?: string; data?: string };

/** A wallet that records every transaction it would really send. */
function fake(o: { name?: string; accounts?: () => string[]; mayUse?: (from: string) => boolean; chain?: () => string; on?: (method: string, params: unknown) => unknown } = {}) {
  const calls: string[] = [], sent: Tx[] = [];
  const accounts = o.accounts ?? (() => [A]);
  const provider = { request: async ({ method, params }: { method: string; params?: unknown }) => {
    calls.push(method);
    const special = await o.on?.(method, params);
    if (special !== undefined) return special;
    if (method === "eth_requestAccounts" || method === "eth_accounts") return accounts();
    if (method === "eth_chainId") return o.chain?.() ?? "0xa4ec";
    if (["wallet_switchEthereumChain", "wallet_addEthereumChain", "wallet_requestPermissions"].includes(method)) return null;
    if (method === "eth_sendTransaction") {
      const tx = (params as Tx[])[0]!;
      if (!(o.mayUse?.(tx.from) ?? true)) throw err(4100);
      sent.push(tx);
      return HASH;
    }
    throw err(4200);
  } };
  return { calls, sent, count: (m: string) => calls.filter((c) => c === m).length, wallet: { id: o.name ?? "t", name: o.name ?? "Test Wallet", provider } satisfies BrowserWallet };
}
type Fake = ReturnType<typeof fake>;
/** A browser with these wallets installed, all fighting over one window.ethereum. */
function browser(wallets: Fake[], shared: unknown = wallets.at(-1)?.wallet.provider, announce = wallets.length > 1) {
  const win = Object.assign(new EventTarget(), { ethereum: shared });
  if (announce) win.addEventListener("eip6963:requestProvider", () => wallets.forEach((w) => win.dispatchEvent(Object.assign(new Event("eip6963:announceProvider"), { detail: { info: { rdns: w.wallet.id, name: w.wallet.name }, provider: w.wallet.provider } }))));
  vi.stubGlobal("window", win);
}
const undo: (() => void)[] = [];
const picks = (choose: (w: BrowserWallet[]) => BrowserWallet | null) => { const p = vi.fn(async (w: BrowserWallet[]) => choose(w)); undo.push(setWalletPicker(p)); return p; };
afterEach(() => { undo.splice(0).forEach((f) => f()); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers(); });
const pin = (f: Fake, account = A): Pinned => ({ wallet: f.wallet, account, provider: f.wallet.provider });

describe("which wallet an action uses", () => {
  it("doesn't ask when only one is installed", async () => {
    const f = fake(), p = picks(() => null);
    browser([f]);
    expect((await chooseWallet()).provider).toBe(f.wallet.provider);
    expect(p).not.toHaveBeenCalled();
  });
  it("asks when several are, and uses only the one chosen", async () => {
    const one = fake({ name: "One" }), two = fake({ name: "Two", accounts: () => [B] });
    browser([one, two]);
    picks((w) => w.find((x) => x.name === "One")!);
    expect((await pinWallet()).account).toBe(A);
    expect(two.calls).toEqual([]);
  });
  it("stops, with nothing sent, when the person closes the chooser", async () => {
    browser([fake({ name: "One" }), fake({ name: "Two" })]);
    picks(() => null);
    const e = await pinWallet().catch((x) => x);
    expect(e).toBeInstanceOf(WalletActionError);
    expect(walletSendOutcome(e)).toBe("cancelled");
  });
  it("finds the wallet that holds the needed account, without asking or prompting", async () => {
    const one = fake({ name: "One" }), two = fake({ name: "Two", accounts: () => [B] }), p = picks(() => null);
    browser([one, two]);
    expect((await chooseWallet(B)).name).toBe("Two");
    expect(p).not.toHaveBeenCalled();
    expect([one.count("eth_requestAccounts"), two.count("eth_requestAccounts")]).toEqual([0, 0]);
  });
  it("asks when two wallets hold it, or none does", async () => {
    const both = picks((w) => w[1]!);
    browser([fake({ name: "One" }), fake({ name: "Two" })]);
    expect((await chooseWallet(A)).name).toBe("Two");
    expect((await chooseWallet(B)).name).toBe("Two");
    expect(both).toHaveBeenCalledTimes(2);
  });
  it("isn't held up by a wallet that never answers", async () => {
    vi.useFakeTimers();
    const stuck = fake({ name: "Stuck", on: (m) => (m === "eth_accounts" ? new Promise(() => {}) : undefined) }), two = fake({ name: "Two", accounts: () => [B] });
    browser([stuck, two]);
    const chosen = chooseWallet(B);
    await vi.advanceTimersByTimeAsync(3_000);
    expect((await chosen).name).toBe("Two");
  });
  it("says so when there is no wallet", async () => {
    browser([], undefined);
    await expect(chooseWallet()).rejects.toThrow(/No wallet found/);
  });
  it("a removed chooser is never asked", async () => {
    const p = vi.fn(async () => null);
    setWalletPicker(p)();
    const last = fake({ name: "Two" });
    browser([fake({ name: "One" }), last]);
    expect((await chooseWallet()).provider).toBe(last.wallet.provider);
    expect(p).not.toHaveBeenCalled();
  });
});

describe("pinning one account", () => {
  it("uses the needed account even when the wallet lists another first", async () => {
    const f = fake({ accounts: () => [B, A] });
    expect((await pinWallet({ wallet: f.wallet, want: A.toUpperCase().replace("0X", "0x") })).account).toBe(A);
  });
  it("asks the wallet to share the needed account, then stops if it doesn't", async () => {
    let shared = [B];
    const f = fake({ accounts: () => shared, on: (m) => { if (m === "wallet_requestPermissions") { shared = [B, A]; return null; } return undefined; } });
    expect((await pinWallet({ wallet: f.wallet, want: A })).account).toBe(A);
    const no = fake({ accounts: () => [B] });
    await expect(pinWallet({ wallet: no.wallet, want: A })).rejects.toThrow(/isn't using the account this needs \(0x1111…1111\)/);
    expect(no.count("wallet_requestPermissions")).toBe(1);
  });
  it("never settles for another account when changing network changed it", async () => {
    let cur = [A], chain = "0x1";
    const f = fake({ accounts: () => cur, chain: () => chain, on: (m) => { if (m === "wallet_switchEthereumChain") { chain = "0xa4ec"; cur = [B]; return null; } return undefined; } });
    await expect(pinWallet({ wallet: f.wallet, want: A })).rejects.toThrow(/isn't using the account/);
    cur = [A]; chain = "0x1";
    expect((await pinWallet({ wallet: f.wallet })).account).toBe(B);
  });
  it("keeps the account when the wallet only reorders its list", async () => {
    let cur = [A], chain = "0x1";
    const f = fake({ accounts: () => cur, chain: () => chain, on: (m) => { if (m === "wallet_switchEthereumChain") { chain = "0xa4ec"; cur = [B, A]; return null; } return undefined; } });
    expect((await pinWallet({ wallet: f.wallet })).account).toBe(A);
  });
  it("doesn't ask to change network when it is already Celo", async () => {
    const f = fake();
    await pinWallet({ wallet: f.wallet });
    expect(f.count("wallet_switchEthereumChain")).toBe(0);
  });
  it("adds Celo to a wallet that doesn't know it, and stops if it stays elsewhere", async () => {
    let chain = "0x1", known = false;
    const f = fake({ chain: () => chain, on: (m) => {
      if (m === "wallet_addEthereumChain") { known = true; return null; }
      if (m === "wallet_switchEthereumChain") { if (!known) throw err(4902); chain = "0xa4ec"; return null; }
      return undefined;
    } });
    expect((await pinWallet({ wallet: f.wallet })).account).toBe(A);
    await expect(pinWallet({ wallet: fake({ chain: () => "0x1" }).wallet })).rejects.toThrow(/Select Celo mainnet/);
    const declined = fake({ chain: () => "0x1", on: (m) => { if (m === "wallet_switchEthereumChain") throw err(4001); return undefined; } });
    await expect(pinWallet({ wallet: declined.wallet })).rejects.toMatchObject({ code: 4001 });
    expect(declined.count("wallet_addEthereumChain")).toBe(0);
  });
  it("needs an account", async () => { await expect(pinWallet({ wallet: fake({ accounts: () => [] }).wallet })).rejects.toThrow(/didn't share an account/); });
});

describe("just before sending", () => {
  it("stops if the account or the network changed", async () => {
    await expect(assertPinned(pin(fake()))).resolves.toBeUndefined();
    await expect(assertPinned(pin(fake({ accounts: () => [B] })))).rejects.toThrow(/changed accounts/);
    await expect(assertPinned(pin(fake({ chain: () => "0x1" })))).rejects.toThrow(/left the Celo network/);
  });
  it("accepts the account in any capitals, and a wallet that can't list accounts", async () => {
    await expect(assertPinned(pin(fake({ accounts: () => [LOWER.toUpperCase().replace("0X", "0x")] }), LOWER))).resolves.toBeUndefined();
    await expect(assertPinned(pin(fake({ accounts: () => [] })))).resolves.toBeUndefined();
  });
  it("sends the address as the wallet wrote it, and touches nothing else", async () => {
    const f = fake(), p = pinnedProvider(pin(f, LOWER));
    await p.request({ method: "eth_sendTransaction", params: [{ from: "0xAECE94133717009BC7573DA1199F7AA865B34435", to: B, data: "0x01" }] });
    await p.request({ method: "eth_sendTransaction", params: [{ from: B, to: A }] });
    expect(f.sent).toEqual([{ from: LOWER, to: B, data: "0x01" }, { from: B, to: A }]);
  });
});

describe("a wallet that says it isn't authorized", () => {
  const steady = async () => 7;
  /** Refuses until the person gives permission. */
  const forgetful = (o: Parameters<typeof fake>[0] = {}) => {
    let granted = false;
    return fake({ ...o, mayUse: () => granted, on: (m, p) => { if (m === "wallet_requestPermissions") granted = true; return o.on?.(m, p); } });
  };
  const send = (f: Fake, count: () => Promise<number> = steady, waitMs?: number) => sendWithPermission(pin(f), () => f.wallet.provider.request({ method: "eth_sendTransaction", params: [{ from: A }] }), count, waitMs);

  it("asks for permission and sends exactly once", async () => {
    const f = forgetful();
    expect(await send(f)).toBe(HASH);
    expect(f.sent).toHaveLength(1);
    expect(f.count("wallet_requestPermissions")).toBe(1);
  });
  it("leaves a healthy wallet alone", async () => {
    const f = fake();
    await send(f);
    expect([f.sent.length, f.count("wallet_requestPermissions")]).toEqual([1, 0]);
  });
  it.each([["declined", err(4001)], ["connection lost", new TypeError("Failed to fetch")], ["internal error", err(-32603)], ["disconnected", err(4900)], ["nothing recognisable", new Error("4100")]])("never sends again after: %s", async (_, problem) => {
    const f = fake({ on: (m) => { if (m === "eth_sendTransaction") throw problem; return undefined; } });
    await expect(send(f)).rejects.toBe(problem);
    expect([f.count("eth_sendTransaction"), f.count("wallet_requestPermissions")]).toEqual([1, 0]);
  });
  it("never sends again if Celo shows the account sent something, and doesn't call it unsent", async () => {
    let n = 7;
    const f = forgetful({ on: (m) => { if (m === "eth_sendTransaction") n = 8; return undefined; } });
    const e = await send(f, async () => n).catch((x) => x);
    expect(e.message).toMatch(/has sent something on Celo since/);
    expect(walletSendOutcome(e)).toBe("unknown");
    expect(f.sent).toHaveLength(0);
    expect(f.count("eth_sendTransaction")).toBe(1);
  });
  it("trusts the server that is ahead when two disagree", async () => {
    const answers = [7, 7, 8];
    const f = forgetful();
    await expect(send(f, async () => answers.shift()!)).rejects.toThrow(/has sent something/);
    expect(f.sent).toHaveLength(0);
  });
  it.each([["before", [null, 7, 7]], ["after", [7, null, 7]]])("doesn't send again when Celo couldn't be asked %s", async (_, answers) => {
    const queue = [...(answers as (number | null)[])];
    const f = forgetful();
    const e = await send(f, async () => { const v = queue.shift(); if (v === null) throw new Error("HTTP request failed"); return v!; }).catch((x) => x);
    expect(e).toMatchObject({ code: 4100, message: expect.stringMatching(/won't let this site use 0x1111…1111/) });
    expect(walletSendOutcome(e)).toBe("not_sent");
    expect(f.sent).toHaveLength(0);
  });
  it("doesn't hold a payment back on an endpoint that never answers", async () => {
    vi.useFakeTimers();
    const f = fake();
    const sending = send(f, () => new Promise(() => {}), 4_000);
    await vi.advanceTimersByTimeAsync(4_100);
    expect(await sending).toBe(HASH);
  });
  it("never moves to another account, even if the person offers one", async () => {
    let granted = false;
    const f = fake({ accounts: () => (granted ? [B] : [A]), mayUse: (from) => from === B, on: (m) => { if (m === "wallet_requestPermissions") { granted = true; return null; } return undefined; } });
    await expect(send(f)).rejects.toThrow(/won't let this site use 0x1111…1111/);
    expect(f.sent).toHaveLength(0);
  });
  it("stops if the account changes between permission and sending", async () => {
    let granted = false, requests = 0;
    const f = fake({ mayUse: () => granted, on: (m) => { if (m === "wallet_requestPermissions") { granted = true; return null; } if (m === "eth_requestAccounts") requests++; if (m === "eth_accounts" && requests) return [B]; return undefined; } });
    await expect(send(f)).rejects.toThrow(/changed accounts/);
    expect(f.sent).toHaveLength(0);
  });
  it("stops after one more refusal", async () => {
    const f = fake({ mayUse: () => false });
    await expect(send(f)).rejects.toMatchObject({ code: 4100 });
    expect([f.count("eth_sendTransaction"), f.count("wallet_requestPermissions")]).toEqual([2, 1]);
  });
  it("reports the second attempt's own problem, which may have sent money", async () => {
    let n = 0;
    const f = fake({ on: (m) => { if (m === "eth_sendTransaction") throw n++ ? new TypeError("Failed to fetch") : err(4100); return undefined; } });
    const e = await send(f).catch((x) => x);
    expect(walletSendOutcome(e)).toBe("unknown");
    expect(f.count("eth_sendTransaction")).toBe(2);
  });
  it("says nothing was sent when the person declines, or the prompt itself fails", async () => {
    const declined = fake({ mayUse: () => false, on: (m) => { if (m === "wallet_requestPermissions") throw err(4001); return undefined; } });
    expect(walletSendOutcome(await send(declined).catch((x) => x))).toBe("cancelled");
    const broken = fake({ mayUse: () => false, on: (m) => { if (m === "wallet_requestPermissions") throw new TypeError("Failed to fetch"); return undefined; } });
    expect(walletSendOutcome(await send(broken).catch((x) => x))).toBe("not_sent");
    expect(declined.sent.length + broken.sent.length).toBe(0);
  });
});

describe("an action that takes two transactions", () => {
  const step = { address: "0xcebA9300f2b948710d2653dD7B07f33A8B32118C" as const, abi: erc20Abi as Abi, functionName: "transfer", args: [B, 1n], attribution: null };
  async function lib() {
    const m = await import("@/lib/celo-browser");
    const reader = m.celoReader as unknown as Record<"simulateContract" | "waitForTransactionReceipt" | "getTransactionCount", () => Promise<unknown>>;
    vi.spyOn(reader, "simulateContract").mockImplementation((async (p: object) => ({ request: p })) as never);
    vi.spyOn(reader, "waitForTransactionReceipt").mockResolvedValue({ status: "success" });
    vi.spyOn(reader, "getTransactionCount").mockResolvedValue(7);
    return m;
  }
  it("sends both from the account it started with", async () => {
    const f = fake();
    browser([f]);
    const m = await lib(), from = await m.connectCelo();
    await m.sendCelo({ ...step, from }); await m.sendCelo({ ...step, from });
    expect(f.sent.map((t) => t.from)).toEqual([A, A]);
  });
  it("stops the second when the account changed, before asking the wallet", async () => {
    let cur = A;
    const f = fake({ accounts: () => [cur] });
    browser([f]);
    const m = await lib(), from = await m.connectCelo();
    await m.sendCelo({ ...step, from });
    cur = B;
    let stage: FundingStage = "approved";
    const e = await m.sendCelo({ ...step, from, onAsk: () => { stage = "asked"; } }).catch((x) => x);
    expect(m.walletError(e)).toMatch(/changed accounts/);
    expect(f.sent.map((t) => t.from)).toEqual([A]);
    expect(stage).toBe("approved");
    expect(fundingErrorNote(stage, e)).toMatch(/No money has been set aside yet/);
  });
  it("notices an account that changes while the action is being checked", async () => {
    let cur = A;
    const f = fake({ accounts: () => [cur] });
    browser([f]);
    const m = await lib(), from = await m.connectCelo();
    vi.spyOn(m.celoReader as unknown as { simulateContract: () => Promise<unknown> }, "simulateContract").mockImplementation((async (p: object) => { cur = B; return { request: p }; }) as never);
    await expect(m.sendCelo({ ...step, from })).rejects.toThrow(/changed accounts/);
    expect(f.sent).toHaveLength(0);
  });
  it("stays in the chosen wallet though another owns window.ethereum, asking only once", async () => {
    const one = fake({ name: "One" }), two = fake({ name: "Two", accounts: () => [B] });
    let n = 0;
    browser([one, two], { request: (r: { method: string }) => (n++ % 2 ? one : two).wallet.provider.request(r) });
    const p = picks((w) => w.find((x) => x.name === "One")!);
    const m = await lib(), from = await m.connectCelo();
    await m.sendCelo({ ...step, from }); await m.sendCelo({ ...step, from });
    expect(one.sent.map((t) => t.from)).toEqual([A, A]);
    expect(two.calls).toEqual([]);
    expect(p).toHaveBeenCalledOnce();
  });
  it("pays from a wallet that compares the address letter for letter", async () => {
    const f = fake({ accounts: () => [LOWER], mayUse: (x) => x === LOWER });
    browser([f]);
    const m = await lib();
    expect(await m.sendCelo(step)).toBe(HASH);
    expect(f.count("wallet_requestPermissions")).toBe(0);
  });
  it("recovers from a dropped permission in the middle, sending each step once", async () => {
    let granted = true;
    const f = fake({ mayUse: () => granted, on: (m) => { if (m === "wallet_requestPermissions") granted = true; return undefined; } });
    browser([f]);
    const m = await lib(), from = await m.connectCelo(), asked: string[] = [];
    await m.sendCelo({ ...step, from, onAsk: () => asked.push("1") });
    granted = false;
    await m.sendCelo({ ...step, from, onAsk: () => asked.push("2") });
    expect(f.sent).toHaveLength(2);
    expect(asked).toEqual(["1", "2"]);
  });
  it("keeps the tag on the transaction when it is sent again", async () => {
    let granted = false;
    const f = fake({ mayUse: () => granted, on: (m) => { if (m === "wallet_requestPermissions") granted = true; return undefined; } });
    browser([f]);
    const m = await lib();
    await m.sendCelo({ ...step, attribution: "0xcafe1234" });
    expect(f.sent).toHaveLength(1);
    expect(f.sent[0]!.data!.endsWith("cafe1234")).toBe(true);
  });
  it("uses the account the campaign was funded from, and refuses any other", async () => {
    const f = fake({ accounts: () => [B, A] });
    browser([f]);
    const m = await lib();
    await m.sendCelo({ ...step, from: await m.connectCelo({ want: A }) });
    expect(f.sent.map((t) => t.from)).toEqual([A]);
    const only = fake({ accounts: () => [B] });
    browser([only]);
    await expect(m.connectCelo({ want: A })).rejects.toThrow(/0x1111…1111/);
    expect(only.sent).toHaveLength(0);
  });
  it("words wallet answers for a person", async () => {
    const m = await lib();
    expect(m.walletError(err(4100))).toMatch(/won't let this site use that account/);
    expect(m.walletError(new Error("x", { cause: err(4001) }))).toMatch(/You declined/);
    expect(m.walletError(err(-32002))).toMatch(/already has a request waiting/);
    expect(m.walletError(new WalletActionError("w".repeat(300), 4100))).toHaveLength(300);
  });
});
