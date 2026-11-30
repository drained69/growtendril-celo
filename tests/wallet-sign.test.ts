import { describe, expect, it, vi } from "vitest";
import { hexToString, recoverMessageAddress, type Hex } from "viem";
import { privateKeyToAccount, generatePrivateKey } from "viem/accounts";
import { discoverWallets, signWithWallet, walletCode, WalletSignError, type BrowserWallet, type Eip1193 } from "@/lib/wallet-sign";

const keyA = privateKeyToAccount(generatePrivateKey()), keyB = privateKeyToAccount(generatePrivateKey());
const A = keyA.address.toLowerCase(), B = keyB.address.toLowerCase();
const keys: Record<string, typeof keyA> = { [A]: keyA, [B]: keyB };
const err = (code: number, message = "wallet error") => Object.assign(new Error(message), { code });

/** A wallet that really signs, and only for accounts this site may use. */
function fake(o: { accounts?: () => string[]; mayUse?: (address: string) => boolean; onMethod?: (method: string, params: unknown) => unknown } = {}) {
  const calls: string[] = [];
  const accounts = o.accounts ?? (() => [A]);
  const provider: Eip1193 = { request: async ({ method, params }) => {
    calls.push(method);
    const special = await o.onMethod?.(method, params);
    if (special !== undefined) return special;
    if (method === "eth_requestAccounts" || method === "eth_accounts") return accounts();
    if (method === "wallet_switchEthereumChain" || method === "wallet_requestPermissions") return null;
    if (method === "personal_sign") {
      const [data, address] = params as [Hex, string];
      if (!(o.mayUse ?? ((a) => accounts().some((x) => x.toLowerCase() === a.toLowerCase())))(address)) throw err(4100);
      return keys[address.toLowerCase()]!.signMessage({ message: hexToString(data) });
    }
    throw err(4200);
  } };
  return { calls, count: (m: string) => calls.filter((c) => c === m).length, wallet: { id: "t", name: "Test Wallet", provider } satisfies BrowserWallet };
}
const prepare = vi.fn(async (account: string) => ({ message: `I agree.\nPay me at: ${account.toLowerCase()}`, issuedAt: "now" }));
/** Signed by the account it names, over words that name the same account. */
async function expectSound(r: { account: string; signature: string; prepared: { message: string } }, who: string) {
  expect(r.account.toLowerCase()).toBe(who);
  expect(r.prepared.message).toContain(who);
  expect((await recoverMessageAddress({ message: r.prepared.message, signature: r.signature as Hex })).toLowerCase()).toBe(who);
}

describe("signing with a person's wallet", () => {
  it("signs once, with no extra prompts, when the wallet is healthy", async () => {
    const f = fake();
    await expectSound(await signWithWallet(f.wallet, prepare), A);
    expect(f.count("personal_sign")).toBe(1);
    expect(f.count("wallet_requestPermissions")).toBe(0);
  });

  it("asks for permission and signs when the account was no longer authorized", async () => {
    let granted = false;
    const permission = vi.fn();
    const f = fake({ mayUse: () => granted, onMethod: (m) => { if (m === "wallet_requestPermissions") granted = true; return undefined; } });
    await expectSound(await signWithWallet(f.wallet, prepare, { permission }), A);
    expect(f.count("personal_sign")).toBe(2);
    expect(permission).toHaveBeenCalledOnce();
  });

  it("rebuilds the agreement when the person picks another account", async () => {
    let current = [A];
    const seen: string[] = [];
    const f = fake({ accounts: () => current, mayUse: (a) => a.toLowerCase() === B, onMethod: (m) => { if (m === "wallet_requestPermissions") current = [B]; return undefined; } });
    await expectSound(await signWithWallet(f.wallet, prepare, { signing: (p) => void seen.push(p.message) }), B);
    expect(seen.at(-1)).toContain(B);
    expect(seen.at(-1)).not.toContain(A);
  });

  it("follows an account switch made while the agreement was being prepared", async () => {
    let current = [A];
    const f = fake({ accounts: () => current });
    const slow = async (account: string) => { const p = await prepare(account); current = [B]; return p; };
    await expectSound(await signWithWallet(f.wallet, slow), B);
  });

  it("follows an account switch caused by changing network", async () => {
    let current = [A];
    const f = fake({ accounts: () => current, onMethod: (m) => { if (m === "wallet_switchEthereumChain") { current = [B]; return null; } return undefined; } });
    await expectSound(await signWithWallet(f.wallet, prepare), B);
  });

  it("never prepares words for an account that is no longer active", async () => {
    let current = [A];
    const asked: string[] = [];
    const f = fake({ accounts: () => current, onMethod: (m) => { if (m === "wallet_switchEthereumChain") { current = [B]; return null; } return undefined; } });
    await signWithWallet(f.wallet, async (account) => { asked.push(account); return prepare(account); });
    expect(asked).toEqual([B]);
  });

  it("signs for the account picked, in a wallet that can't list its active account", async () => {
    let picked = false;
    const f = fake({ mayUse: (a) => a.toLowerCase() === B, onMethod: (m) => {
      if (m === "eth_accounts") throw err(4200);
      if (m === "wallet_requestPermissions") { picked = true; return null; }
      return m === "eth_requestAccounts" ? [picked ? B : A] : undefined;
    } });
    await expectSound(await signWithWallet(f.wallet, prepare), B);
  });

  it("gives up on a wallet whose account never settles, without asking it to sign", async () => {
    let n = 0;
    const f = fake({ onMethod: (m) => (m === "eth_accounts" ? [n++ % 2 ? A : B] : undefined) });
    await expect(signWithWallet(f.wallet, prepare)).rejects.toThrow(/keeps changing accounts/);
    expect(f.count("personal_sign")).toBe(0);
  });

  it("keeps the chosen account when the wallet lists others first", async () => {
    let current = [A];
    const f = fake({ accounts: () => current, onMethod: (m) => { if (m === "wallet_switchEthereumChain") { current = [B, A]; return null; } return undefined; } });
    await expectSound(await signWithWallet(f.wallet, prepare), A);
  });

  it("keeps the chosen account when permission is given to several", async () => {
    let current = [A], granted = false;
    const f = fake({ accounts: () => current, mayUse: () => granted, onMethod: (m) => { if (m === "wallet_requestPermissions") { granted = true; current = [B, A]; return null; } return undefined; } });
    await expectSound(await signWithWallet(f.wallet, prepare), A);
  });

  it("gives the address back exactly as the wallet wrote it", async () => {
    for (const exact of [A, keyA.address]) {
      const f = fake({ accounts: () => [exact], mayUse: (a) => a === exact });
      await expectSound(await signWithWallet(f.wallet, prepare), A);
      expect(f.count("personal_sign")).toBe(1);
    }
  });

  it("signs in a wallet that can't switch to Celo", async () => {
    for (const code of [4001, 4200, 4902, -32601]) {
      const f = fake({ onMethod: (m) => { if (m === "wallet_switchEthereumChain") throw err(code); return undefined; } });
      await expectSound(await signWithWallet(f.wallet, prepare), A);
    }
  });

  it("falls back to connecting again when the wallet has no permission picker", async () => {
    let connects = 0;
    const f = fake({ mayUse: () => connects > 1, onMethod: (m) => { if (m === "eth_requestAccounts") connects++; if (m === "wallet_requestPermissions") throw err(4200); return undefined; } });
    await expectSound(await signWithWallet(f.wallet, prepare), A);
  });

  it("stops after one more try, and says what to do, naming the account", async () => {
    const f = fake({ mayUse: () => false });
    await expect(signWithWallet(f.wallet, prepare)).rejects.toThrow(`Test Wallet won't let this site use ${A.slice(0, 6)}…${A.slice(-4)}`);
    expect(f.count("personal_sign")).toBe(2);
    expect(f.count("wallet_requestPermissions")).toBe(1);
  });

  it("never asks again after the person says no", async () => {
    const signing = fake({ onMethod: (m) => { if (m === "personal_sign") throw err(4001); return undefined; } });
    await expect(signWithWallet(signing.wallet, prepare)).rejects.toThrow(/You declined/);
    expect(signing.count("personal_sign")).toBe(1);
    const asking = fake({ mayUse: () => false, onMethod: (m) => { if (m === "wallet_requestPermissions") throw err(4001); return undefined; } });
    await expect(signWithWallet(asking.wallet, prepare)).rejects.toThrow(/You declined/);
    expect(asking.count("personal_sign")).toBe(1);
  });

  it.each([
    [-32002, /already has a request waiting/],
    [4200, /can't sign messages/],
    [-32601, /can't sign messages/],
  ])("explains wallet code %s", async (code, words) => {
    const f = fake({ onMethod: (m) => { if (m === "personal_sign") throw err(code); return undefined; } });
    await expect(signWithWallet(f.wallet, prepare)).rejects.toThrow(words);
    expect(f.count("personal_sign")).toBe(1);
  });

  it("passes on the server's reason and asks the wallet for nothing more", async () => {
    const f = fake();
    await expect(signWithWallet(f.wallet, async () => { throw new WalletSignError("All spots in this campaign are taken"); })).rejects.toThrow("All spots in this campaign are taken");
    expect(f.count("personal_sign")).toBe(0);
  });

  it("refuses an empty account list and a non-signature", async () => {
    await expect(signWithWallet(fake({ accounts: () => [] }).wallet, prepare)).rejects.toThrow(/didn't share an account/);
    await expect(signWithWallet(fake({ onMethod: (m) => (m === "personal_sign" ? "ok" : undefined) }).wallet, prepare)).rejects.toThrow(/isn't a signature/);
  });

  it("finds the wallet's code however it is wrapped", () => {
    expect(walletCode(err(4100))).toBe(4100);
    expect(walletCode({ code: -32603, data: { originalError: { code: 4100 } } })).toBe(4100);
    expect(walletCode(new Error("x", { cause: { code: -32603, cause: { code: 4100 } } }))).toBe(4100);
    expect(walletCode(new Error("4100"))).toBeNull();
    expect(walletCode(undefined)).toBeNull();
    const loop = new Error("loop"); loop.cause = loop;
    expect(walletCode(loop)).toBeNull();
  });
});

describe("finding the installed wallets", () => {
  function page(announced: { rdns?: string; uuid?: string; name?: string; provider?: unknown }[], ethereum?: unknown) {
    const win = new EventTarget() as EventTarget & { ethereum?: unknown };
    win.ethereum = ethereum;
    win.addEventListener("eip6963:requestProvider", () => {
      for (const a of announced) win.dispatchEvent(Object.assign(new Event("eip6963:announceProvider"), { detail: { info: a, provider: a.provider } }));
    });
    return win as unknown as Window;
  }

  it("reaches the wallet the person chose, though another one owns window.ethereum", async () => {
    const mm = fake(), other = fake({ accounts: () => [B] });
    // Connecting goes to one wallet and signing to the other: the shared object can't be trusted.
    const mixed: Eip1193 = { request: (r) => (r.method === "personal_sign" ? other.wallet.provider : mm.wallet.provider).request(r) };
    await expect(signWithWallet({ id: "shared", name: "your wallet", provider: mixed }, prepare)).rejects.toThrow(/won't let this site use/);
    const found = await discoverWallets(page([{ rdns: "io.metamask", name: "MetaMask", provider: mm.wallet.provider }, { rdns: "com.other", name: "Other", provider: other.wallet.provider }], mixed), 5);
    expect(found.map((w) => w.name)).toEqual(["MetaMask", "Other"]);
    await expectSound(await signWithWallet(found[0]!, prepare), A);
    await expectSound(await signWithWallet(found[1]!, prepare), B);
  });

  it("uses window.ethereum only when no wallet introduces itself, and finds none when there is none", async () => {
    const { provider } = fake().wallet;
    expect(await discoverWallets(page([], provider), 5)).toEqual([{ id: "shared", name: "your wallet", provider }]);
    expect(await discoverWallets(page([]), 5)).toEqual([]);
    expect(await discoverWallets(page([], { not: "a wallet" }), 5)).toEqual([]);
  });

  it("lists each wallet once, ignores broken ones, and keeps names short", async () => {
    const { provider } = fake().wallet;
    const found = await discoverWallets(page([{ rdns: "a", name: "A".repeat(200), provider }, { rdns: "a", name: "A again", provider }, { rdns: "b", name: "Broken" }, { uuid: "u", provider }]), 5);
    expect(found.map((w) => [w.id, w.name.length])).toEqual([["a", 40], ["u", "Browser wallet".length]]);
  });
});
