import { accountsOf, askForPermission, discoverWallets, isProvider, sameAddress, walletCode, type BrowserWallet, type Eip1193 } from "@/lib/wallet-sign";

/**
 * One wallet and one account for a whole action. An action can take several transactions (allow,
 * then fund), and every one of them has to come from the account that was checked at the start.
 */
export interface Pinned {
  wallet: BrowserWallet;
  /** Exactly as the wallet wrote it: some wallets compare it letter for letter. */
  account: string;
  provider: Eip1193;
}

/** A problem already worded for the person. `code` follows EIP-1193: 4001 and 4100 mean nothing was sent. */
export class WalletActionError extends Error {
  constructor(message: string, readonly code?: number) {
    super(message);
  }
}

const DECLINED = 4001, UNAUTHORIZED = 4100, UNKNOWN_CHAIN = 4902;
export const CELO_CHAIN_HEX = "0xa4ec";
export const shortAddress = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const name = (w: BrowserWallet) => w.name.charAt(0).toUpperCase() + w.name.slice(1);

// ───────────────────────────── which wallet ─────────────────────────────

export type WalletPicker = (wallets: BrowserWallet[]) => Promise<BrowserWallet | null>;
let picker: WalletPicker | null = null;
/** The page's wallet chooser registers here. Returns a function that removes it. */
export function setWalletPicker(next: WalletPicker): () => void {
  picker = next;
  return () => { if (picker === next) picker = null; };
}

/** Accounts a wallet already shares with this site. Never prompts, and never waits long for a wallet. */
async function sharedAccounts(wallet: BrowserWallet, waitMs = 1_500): Promise<string[]> {
  return Promise.race([accountsOf(wallet.provider, "eth_accounts").catch(() => [] as string[]), new Promise<string[]>((r) => setTimeout(() => r([]), waitMs))]);
}

/**
 * The wallet to use: the only one installed, the only one holding the account this action needs,
 * or the one the person chooses.
 */
export async function chooseWallet(want?: string): Promise<BrowserWallet> {
  const wallets = await discoverWallets();
  if (!wallets.length) throw new WalletActionError("No wallet found in this browser. Open this page inside a wallet app, or in a browser with a wallet such as MetaMask.", UNAUTHORIZED);
  if (wallets.length === 1) return wallets[0]!;
  if (want) {
    const shared = await Promise.all(wallets.map((w) => sharedAccounts(w)));
    const holders = wallets.filter((_, i) => shared[i]!.some((a) => sameAddress(a, want)));
    if (holders.length === 1) return holders[0]!;
  }
  if (picker) {
    const chosen = await picker(wallets);
    if (!chosen) throw new WalletActionError("You didn't choose a wallet. Nothing was sent.", DECLINED);
    return chosen;
  }
  const ethereum = (window as unknown as { ethereum?: unknown }).ethereum;
  return isProvider(ethereum) ? { id: "shared", name: "your wallet", provider: ethereum } : wallets[0]!;
}

// ───────────────────────────── connecting ─────────────────────────────

const onCelo = async (provider: Eip1193) => {
  const id = await provider.request({ method: "eth_chainId" });
  return typeof id === "string" && Number.parseInt(id, 16) === Number.parseInt(CELO_CHAIN_HEX, 16);
};

async function switchToCelo(provider: Eip1193) {
  if (await onCelo(provider)) return;
  const ask = () => provider.request({ method: "wallet_switchEthereumChain", params: [{ chainId: CELO_CHAIN_HEX }] });
  try {
    await ask();
  } catch (e) {
    if (walletCode(e) !== UNKNOWN_CHAIN) throw e;
    await provider.request({ method: "wallet_addEthereumChain", params: [{ chainId: CELO_CHAIN_HEX, chainName: "Celo", nativeCurrency: { name: "CELO", symbol: "CELO", decimals: 18 }, rpcUrls: ["https://forno.celo.org"], blockExplorerUrls: ["https://celoscan.io"] }] });
    await ask();
  }
  if (!await onCelo(provider)) throw new WalletActionError("Select Celo mainnet in your wallet, then try again. Nothing was sent.", UNAUTHORIZED);
}

/**
 * Connects one wallet on Celo and pins the account. `want` is the account the action needs: it is
 * used even when the wallet lists another first, and the action stops if the wallet doesn't have it.
 */
export async function pinWallet(opts: { want?: string; wallet?: BrowserWallet } = {}): Promise<Pinned> {
  const wallet = opts.wallet ?? await chooseWallet(opts.want);
  const { provider } = wallet;
  let accounts = await accountsOf(provider, "eth_requestAccounts");
  if (!accounts.length) throw new WalletActionError(`${name(wallet)} didn't share an account. Open it, unlock it and try again.`, UNAUTHORIZED);
  const pick = () => (opts.want ? accounts.find((a) => sameAddress(a, opts.want!)) : accounts[0]);
  if (!pick()) accounts = await askForPermission(provider);
  if (!pick()) throw wrongAccount(wallet, opts.want!);
  await switchToCelo(provider);
  // Changing network can change the active account, and nothing has been built on it yet.
  const now = await accountsOf(provider, "eth_accounts").catch(() => [] as string[]);
  if (now.length) {
    const before = pick()!;
    accounts = now.some((a) => sameAddress(a, before)) ? [before] : now;
    if (!pick()) throw wrongAccount(wallet, opts.want!);
  }
  return { wallet, account: pick()!, provider };
}

const wrongAccount = (w: BrowserWallet, want: string) =>
  new WalletActionError(`${name(w)} isn't using the account this needs (${shortAddress(want)}). Switch to it in your wallet and try again. Nothing was sent.`, UNAUTHORIZED);

// ───────────────────────────── sending ─────────────────────────────

/** Just before a transaction: still the same account, still on Celo. */
export async function assertPinned(p: Pinned): Promise<void> {
  const now = await accountsOf(p.provider, "eth_accounts").catch(() => [] as string[]);
  if (now.length && !now.some((a) => sameAddress(a, p.account)))
    throw new WalletActionError(`${name(p.wallet)} changed accounts. Switch back to ${shortAddress(p.account)}, then try again. Nothing more was sent.`, UNAUTHORIZED);
  if (!await onCelo(p.provider)) throw new WalletActionError("Your wallet left the Celo network. Select Celo mainnet, then try again. Nothing more was sent.", UNAUTHORIZED);
}

/** Every request for this account carries the address exactly as the wallet wrote it. */
export const pinnedProvider = (p: Pinned): Eip1193 => ({
  request: (r) => {
    const [tx] = Array.isArray(r.params) ? (r.params as { from?: unknown }[]) : [];
    const ours = r.method === "eth_sendTransaction" && !!tx && typeof tx.from === "string" && sameAddress(tx.from, p.account);
    return p.provider.request(ours ? { ...r, params: [{ ...tx, from: p.account }] } : r);
  },
});

/** A read that gives up rather than hold a payment back on a slow endpoint. */
const within = <T>(ms: number, read: () => Promise<T>) => Promise.race([read().catch(() => null), new Promise<null>((r) => setTimeout(() => r(null), ms))]);

/**
 * Sends once. If the wallet answers "not authorized" (it refused before sending), asks for
 * permission and sends once more, but only for the same account, and only when Celo shows the
 * account has sent nothing meanwhile. Money must never move twice on a wallet's word alone.
 */
export async function sendWithPermission<T>(p: Pinned, send: () => Promise<T>, sentCount: () => Promise<number>, waitMs = 4_000): Promise<T> {
  const before = await within(waitMs, sentCount);
  try {
    return await send();
  } catch (e) {
    if (walletCode(e) !== UNAUTHORIZED) throw e;
    const refused = new WalletActionError(`${name(p.wallet)} won't let this site use ${shortAddress(p.account)}. Open it, connect that account to this site, then try again. If you have more than one wallet extension, turn the others off and reload this page. Nothing was sent.`, UNAUTHORIZED);
    const allowed = await askForPermission(p.provider).catch((asking) => { throw walletCode(asking) === DECLINED ? asking : refused; });
    if (!allowed.some((a) => sameAddress(a, p.account))) throw refused;
    // Asked twice: one server may be a moment behind, and the higher answer is the safe one.
    const after = await Promise.all([within(waitMs, sentCount), within(waitMs, sentCount)]);
    if (before === null || after.some((n) => n === null)) throw refused;
    if (Math.max(...(after as number[])) !== before) throw new WalletActionError(`Your wallet said it refused, but ${shortAddress(p.account)} has sent something on Celo since. Check its activity before trying again.`);
    await assertPinned(p);
    try {
      return await send();
    } catch (again) {
      throw walletCode(again) === UNAUTHORIZED ? refused : again;
    }
  }
}
