import { createPublicClient, createWalletClient, custom, getAddress, http, type Abi, type Address, type Hash, type Hex, type Transport, type WalletClient } from "viem";
import { celo } from "viem/chains";
import { refusalReason, simulateSettled } from "@/lib/celo-settled";
import { assertPinned, pinnedProvider, pinWallet, sendWithPermission, WalletActionError, type Pinned } from "@/lib/wallet-connect";
import { walletCode } from "@/lib/wallet-sign";

export const celoReader = createPublicClient({ chain: celo, transport: http("https://forno.celo.org", { timeout: 20_000, retryCount: 1 }) });

export interface Connection { wallet: WalletClient<Transport, typeof celo>; account: Address; pinned: Pinned }

/**
 * Connects the person's own wallet on Celo mainnet. GrowTendril never receives this key.
 * Pass the connection to every `sendCelo` of the same action, so all of it happens in one wallet
 * and from one account. `want` is the account the action needs.
 */
export async function connectCelo(opts: { want?: string } = {}): Promise<Connection> {
  const pinned = await pinWallet(opts);
  return { wallet: createWalletClient({ chain: celo, transport: custom(pinnedProvider(pinned)) }), account: getAddress(pinned.account), pinned };
}

/** Transactions this account has sent, for telling "refused" from "sent" when a wallet is unclear. */
const sentCount = (account: Address) => () => celoReader.getTransactionCount({ address: account, blockTag: "pending" });

/** Asks the wallet for one transaction, asking for permission first if it has dropped it. */
export const askWallet = <T>(c: Connection, send: () => Promise<T>) => sendWithPermission(c.pinned, send, sentCount(c.account));

/**
 * Simulates first so a refused action costs nothing, then waits for Celo to confirm it.
 * `onAsk` runs just before the wallet is asked, `onSent` as soon as it answers with a transaction,
 * so a caller can tell "nothing was sent" from "it may have been". `from` keeps an action that
 * takes several transactions in the wallet and account it started with.
 */
export async function sendCelo(params: { address: Address; abi: Abi; functionName: string; args: readonly unknown[]; attribution: Hex | null; from?: Connection; onAsk?: () => void; onSent?: (hash: Hash) => void }): Promise<Hash> {
  const connection = params.from ?? await connectCelo();
  const { wallet, account, pinned } = connection;
  const { request } = await simulateSettled(() => celoReader.simulateContract({ account, address: params.address, abi: params.abi, functionName: params.functionName, args: params.args as unknown[] }));
  // Last, because the check above can take a while: the person may have switched accounts meanwhile.
  await assertPinned(pinned);
  params.onAsk?.();
  const hash = await askWallet(connection, () => wallet.writeContract({ ...request, ...(params.attribution ? { dataSuffix: params.attribution } : {}) } as Parameters<typeof wallet.writeContract>[0]));
  params.onSent?.(hash);
  // A second block gives the wallet's own Celo server time to see this transaction before the next one.
  const receipt = await celoReader.waitForTransactionReceipt({ hash, timeout: 90_000, confirmations: 2 });
  if (receipt.status !== "success") throw new Error("The transaction reverted on Celo.");
  return hash;
}

export function walletError(error: unknown): string {
  if (error instanceof WalletActionError) return error.message;
  const value = error as { shortMessage?: string; message?: string; code?: number };
  const code = walletCode(error);
  if (code === 4001) return "You declined the request in your wallet.";
  if (code === 4100) return "Your wallet won't let this site use that account. Open it, connect the account to this site, then try again. Nothing was sent.";
  if (code === -32002) return "Your wallet already has a request waiting. Open it, finish or close that request, then try again.";
  const reason = refusalReason(error);
  if (reason === "funding failed") return "The contract couldn't take the USDC from your wallet. Check that this wallet still holds the full amount, then try again.";
  if (reason) return `The contract on Celo refused this: ${reason.slice(0, 120)}.`;
  return (value?.shortMessage ?? value?.message ?? "The wallet action did not complete").slice(0, 220);
}
