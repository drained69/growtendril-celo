/**
 * What an error after "send" proves about a payment, and a note that a payment was started.
 *
 * Sending the same payment twice costs real money, so an error counts as "not sent" only when its
 * type says so. Wording is not evidence: "Failed to fetch" arrives both before a request leaves
 * the browser and after the payment went through.
 */

/** "cancelled" and "not_sent": no money moved. "unknown": it may have. */
export type SendOutcome = "cancelled" | "not_sent" | "unknown";

type Err = { name?: unknown; code?: unknown; message?: unknown; relayMessage?: unknown; cause?: unknown };

/** An error and everything that caused it. */
function chain(e: unknown): Err[] {
  const out: Err[] = [];
  for (let cur = e; cur && typeof cur === "object" && out.length < 10; cur = (cur as Err).cause) out.push(cur as Err);
  return out;
}

/** After asking a browser wallet to send a transaction. */
export function walletSendOutcome(e: unknown): SendOutcome {
  const errors = chain(e);
  // EIP-1193 user rejection, ethers' name for it, and wallets that only put it in the message.
  if (errors.some((x) => x.code === 4001 || x.code === "ACTION_REJECTED" || /\buser (rejected|denied|declined|cancell?ed)\b/i.test(String(x.message ?? "")))) return "cancelled";
  // 4100 (not authorized) and 4200 (unsupported) are answers the wallet gives instead of sending.
  if (errors.some((x) => x.code === 4100 || x.code === 4200 || /\binsufficient funds\b/i.test(String(x.message ?? "")))) return "not_sent";
  return "unknown";
}

/** Refusals in the relay's own words: it answered, and did not take the payment. */
const RELAY_REFUSED = new Set(["quote_expired", "spend_limit_exceeded", "call_not_permitted", "chain_not_served", "wallet_unknown_to_relay", "price_unavailable"]);

/**
 * After asking Altana to execute a passkey payment. The passkey signs before anything is sent, so
 * a failed or dismissed passkey prompt proves nothing was sent.
 */
export function passkeySendOutcome(e: unknown): SendOutcome {
  for (const x of chain(e)) {
    const name = String(x.name ?? "");
    if (name === "NotAllowedError" || name === "AbortError" || name.endsWith("CredentialRequestFailedError")) return "cancelled";
    if (name === "AltanaError") {
      if (RELAY_REFUSED.has(String(x.code))) return "not_sent";
      // The SDK also reports this code from a balance it reads afterwards, which a payment that
      // went through would lower. Only the relay saying so counts.
      if (x.code === "insufficient_funds" && /insufficient|not enough|deficit|exceeds balance|balance too low/i.test(String(x.relayMessage ?? ""))) return "not_sent";
      return "unknown";
    }
  }
  return "unknown";
}

/** A relay result that says FAILED. 600 is "partly reverted", and no code at all proves nothing. */
export const relayFailureIsFinal = (statusCode: number | undefined) => statusCode !== undefined && statusCode >= 300 && statusCode < 600;

export interface PaymentAttempt {
  startedAt: number;
  from: string;
  hash?: string;
}

/** How long a payment with an unknown result is watched before paying again is offered. */
export const RETRY_AFTER_MS = 5 * 60_000;

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;
const keyFor = (id: string) => `growtendril:payment:${id}`;
const browserStore = (): Store | null => {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
};

export function loadAttempt(id: string, store: Store | null = browserStore()): PaymentAttempt | null {
  try {
    const v = JSON.parse(store?.getItem(keyFor(id)) ?? "null") as PaymentAttempt | null;
    if (!v || typeof v.startedAt !== "number" || typeof v.from !== "string") return null;
    return { startedAt: v.startedAt, from: v.from, ...(/^0x[0-9a-fA-F]{64}$/.test(v.hash ?? "") ? { hash: v.hash } : {}) };
  } catch {
    return null;
  }
}

/** Written before the send, so closing or reloading the page can't lose a payment in flight. */
export function saveAttempt(id: string, attempt: PaymentAttempt, store: Store | null = browserStore()): void {
  try {
    store?.setItem(keyFor(id), JSON.stringify(attempt));
  } catch {
    /* storage is blocked or full: this page still remembers it until it closes */
  }
}

export function clearAttempt(id: string, store: Store | null = browserStore()): void {
  try {
    store?.removeItem(keyFor(id));
  } catch {
    /* nothing was stored */
  }
}
