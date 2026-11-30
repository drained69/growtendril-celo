import { stringToHex } from "viem";

/**
 * Signing a message with the visitor's own wallet. Signing moves no money, so it is safe to ask
 * again when a wallet refuses, which wallets do for reasons a person can't see: another wallet
 * extension answered, the active account changed, or the site's permission for it was dropped.
 */

type Request = { method: string; params?: unknown };
export interface Eip1193 { request: (r: Request) => Promise<unknown> }
export interface BrowserWallet { id: string; name: string; provider: Eip1193 }

/** A problem already worded for the person. */
export class WalletSignError extends Error {}

export const isProvider = (p: unknown): p is Eip1193 => !!p && typeof (p as Eip1193).request === "function";
const isAddress = (a: unknown): a is string => typeof a === "string" && /^0x[0-9a-fA-F]{40}$/.test(a);
export const sameAddress = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const same = sameAddress;
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

/**
 * Every wallet installed in this browser (EIP-6963). Several extensions share `window.ethereum` and
 * the last to load usually wins it, so it is used only when no wallet introduces itself.
 */
export function discoverWallets(win: Window = window, waitMs = 250): Promise<BrowserWallet[]> {
  return new Promise((resolve) => {
    const found = new Map<string, BrowserWallet>();
    const onAnnounce = (event: Event) => {
      const d = (event as CustomEvent<{ info?: { uuid?: unknown; name?: unknown; rdns?: unknown }; provider?: unknown }>).detail;
      if (!isProvider(d?.provider)) return;
      const id = String(d.info?.rdns || d.info?.uuid || d.info?.name || found.size);
      // The name comes from the extension: shown as text only, and kept short.
      if (!found.has(id)) found.set(id, { id, name: String(d.info?.name || "Browser wallet").slice(0, 40), provider: d.provider });
    };
    win.addEventListener("eip6963:announceProvider", onAnnounce);
    win.dispatchEvent(new Event("eip6963:requestProvider"));
    setTimeout(() => {
      win.removeEventListener("eip6963:announceProvider", onAnnounce);
      const shared = (win as unknown as { ethereum?: unknown }).ethereum;
      resolve(found.size ? [...found.values()] : isProvider(shared) ? [{ id: "shared", name: "your wallet", provider: shared }] : []);
    }, waitMs);
  });
}

/** The wallet's error code, wherever the wallet put it. */
export function walletCode(e: unknown): number | null {
  for (let cur = e, depth = 0; cur && typeof cur === "object" && depth < 8; depth++) {
    const x = cur as { code?: unknown; data?: { originalError?: { code?: unknown } }; cause?: unknown };
    for (const code of [x.data?.originalError?.code, x.code]) if (typeof code === "number" && code !== -32603 && code !== -32000) return code;
    cur = x.cause;
  }
  return null;
}
const REJECTED = 4001, UNAUTHORIZED = 4100, BUSY = -32002;
const unsupported = (code: number | null) => code === 4200 || code === -32601 || code === -32004;

export async function accountsOf(provider: Eip1193, method: "eth_accounts" | "eth_requestAccounts"): Promise<string[]> {
  const list = await provider.request({ method });
  return Array.isArray(list) ? list.filter(isAddress) : [];
}

/** The account to sign with: the same one while the wallet still offers it, otherwise the active one. */
async function stillActive(provider: Eip1193, account: string): Promise<string> {
  const now = await accountsOf(provider, "eth_accounts").catch(() => [] as string[]);
  return now.find((a) => same(a, account)) ?? now[0] ?? account;
}

/** Opens the wallet's own account picker, or asks to connect again when it has none. */
export async function askForPermission(provider: Eip1193): Promise<string[]> {
  try {
    await provider.request({ method: "wallet_requestPermissions", params: [{ eth_accounts: {} }] });
  } catch (e) {
    if (!unsupported(walletCode(e))) throw e;
  }
  return accountsOf(provider, "eth_requestAccounts");
}

/** Smart-contract wallets sign for one network, so Celo is offered. Others don't need it to sign. */
async function preferCelo(provider: Eip1193) {
  try {
    await provider.request({ method: "wallet_switchEthereumChain", params: [{ chainId: "0xa4ec" }] });
  } catch {
    /* the signature is checked afterwards either way */
  }
}

export interface Signed<T> { account: string; signature: string; prepared: T }

/**
 * Connects, builds the message for the account that will sign it, and signs. If the wallet says the
 * account isn't authorized, it asks for permission once and tries again. The message is rebuilt
 * whenever the account changes, so nobody signs words naming another wallet.
 */
export async function signWithWallet<T extends { message: string }>(
  wallet: BrowserWallet,
  prepare: (account: string) => Promise<T>,
  on: { connecting?: () => void; signing?: (prepared: T) => void; permission?: () => void } = {},
): Promise<Signed<T>> {
  const { provider } = wallet;
  let account = "";
  try {
    on.connecting?.();
    [account = ""] = await accountsOf(provider, "eth_requestAccounts");
    if (!account) throw new WalletSignError(`${cap(wallet.name)} didn't share an account. Open it, unlock it and try again.`);
    await preferCelo(provider);
    let prepared: T | null = null, preparedFor = "";
    for (let asked = false; ; asked = true) {
      account = await stillActive(provider, account);
      // Preparing takes a moment, and the person may change accounts meanwhile.
      for (let tries = 0; !prepared || !same(preparedFor, account); tries++) {
        if (tries === 3) throw new WalletSignError("Your wallet keeps changing accounts. Choose one, then try again.");
        prepared = await prepare((preparedFor = account));
        account = await stillActive(provider, account);
      }
      on.signing?.(prepared);
      try {
        // The address goes back exactly as the wallet wrote it: some compare it letter for letter.
        const signature = await provider.request({ method: "personal_sign", params: [stringToHex(prepared.message), account] });
        if (typeof signature !== "string" || !/^0x[0-9a-fA-F]+$/.test(signature)) throw new WalletSignError(`${cap(wallet.name)} returned something that isn't a signature. Try another wallet.`);
        return { account, signature, prepared };
      } catch (e) {
        if (walletCode(e) !== UNAUTHORIZED || asked) throw e;
        on.permission?.();
        const allowed = await askForPermission(provider);
        if (!allowed.length) throw e;
        // Keep the same account when it is still offered; otherwise sign for the one they picked.
        account = allowed.find((a) => same(a, account)) ?? allowed[0]!;
      }
    }
  } catch (e) {
    throw e instanceof WalletSignError ? e : new WalletSignError(explain(e, wallet.name, account));
  }
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function explain(e: unknown, name: string, account: string): string {
  const code = walletCode(e);
  const who = cap(name);
  if (code === REJECTED) return "You declined the request in your wallet. Nothing was signed.";
  if (code === BUSY) return `${who} already has a request waiting. Open it, finish or close that request, then try again.`;
  if (code === UNAUTHORIZED) return `${who} won't let this site use ${account ? short(account) : "your account"}. Open it, choose that account and connect it to this site, then try again. If you have more than one wallet extension, turn the others off and reload this page.`;
  if (unsupported(code)) return `${who} can't sign messages. Open this page with another wallet, such as MetaMask.`;
  const x = e as { shortMessage?: unknown; message?: unknown };
  return String(x?.shortMessage ?? x?.message ?? "The wallet didn't finish. Try again.").slice(0, 220);
}
