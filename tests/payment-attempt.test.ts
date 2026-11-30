import { describe, expect, it } from "vitest";
import { AltanaError } from "@altananetwork/sdk";
import { clearAttempt, loadAttempt, passkeySendOutcome, relayFailureIsFinal, saveAttempt, walletSendOutcome } from "@/lib/payment-attempt";

const named = (name: string, message: string, cause?: unknown) => Object.assign(new Error(message, { cause }), { name });
const altana = (code: ConstructorParameters<typeof AltanaError>[0]["code"], relayMessage?: string) => new AltanaError({ code, statement: "It failed.", action: "Try again.", ...(relayMessage ? { relayMessage } : {}) });
const memory = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
};

describe("what an error proves about a passkey payment", () => {
  it.each([
    ["connection lost", new TypeError("Failed to fetch")],
    ["relay unreachable", altana("relay_unreachable", "Failed to fetch")],
    ["a message that says rejected", new Error("Request rejected by upstream")],
    ["a message that says denied", new Error("Access denied")],
    ["a message that says not allowed", new Error("Method not allowed")],
    ["a message that says cancelled", new Error("The operation was cancelled")],
    ["an unexplained relay failure", altana("unknown")],
    ["a dropped bundle", new Error("The relay reported this transaction FAILED with no receipt on any chain")],
    ["a shortfall read from the balance afterwards", altana("insufficient_funds")],
    ["a shortfall the relay's words don't mention", altana("insufficient_funds", "intent reverted: 0x")],
    ["not an error", "boom"],
    ["nothing", undefined],
  ])("%s: the money may have moved", (_, e) => expect(passkeySendOutcome(e)).toBe("unknown"));

  it("knows a dismissed passkey prompt sent nothing, however the SDK wraps it", () => {
    const dismissed = named("NotAllowedError", "The operation either timed out or was not allowed.");
    expect(passkeySendOutcome(dismissed)).toBe("cancelled");
    expect(passkeySendOutcome(named("WebAuthnP256.CredentialRequestFailedError", "Failed to request credential.", dismissed))).toBe("cancelled");
    expect(passkeySendOutcome(named("Error", "outer", named("AbortError", "aborted")))).toBe("cancelled");
  });

  it("knows the relay turned the payment down when the relay says so", () => {
    expect(passkeySendOutcome(altana("quote_expired", "quote has expired"))).toBe("not_sent");
    expect(passkeySendOutcome(altana("insufficient_funds", "insufficient balance for fee"))).toBe("not_sent");
  });

  it("trusts a FAILED status only when it can't have run in part", () => {
    expect([300, 400, 500].map(relayFailureIsFinal)).toEqual([true, true, true]);
    expect([600, 200, undefined].map(relayFailureIsFinal)).toEqual([false, false, false]);
  });

  it("survives a circular cause", () => {
    const e = new Error("loop");
    e.cause = e;
    expect(passkeySendOutcome(e)).toBe("unknown");
  });
});

describe("what an error proves about a browser wallet payment", () => {
  it.each([
    ["user rejection code", { code: 4001, message: "nope" }, "cancelled"],
    ["wrapped user rejection", new Error("failed", { cause: { code: 4001 } }), "cancelled"],
    ["rejection in words only", new Error("MetaMask Tx Signature: User denied transaction signature."), "cancelled"],
    ["not enough for the fee", new Error("insufficient funds for gas * price + value"), "not_sent"],
    ["account not authorized for this site", { code: 4100, message: "Unauthorized" }, "not_sent"],
    ["method the wallet doesn't have", new Error("x", { cause: { code: 4200 } }), "not_sent"],
    ["a node that rejected something", new Error("transaction rejected"), "unknown"],
    ["connection lost", new TypeError("Failed to fetch"), "unknown"],
    ["internal error", { code: -32603, message: "Internal JSON-RPC error." }, "unknown"],
  ] as const)("%s", (_, e, outcome) => expect(walletSendOutcome(e)).toBe(outcome));
});

describe("remembering a payment in flight", () => {
  const hash = `0x${"a".repeat(64)}`;
  it("survives a reload, per invoice, until it is resolved", () => {
    const store = memory();
    saveAttempt("inv1", { startedAt: 5, from: "0xabc" }, store);
    expect(loadAttempt("inv1", store)).toEqual({ startedAt: 5, from: "0xabc" });
    expect(loadAttempt("inv2", store)).toBeNull();
    saveAttempt("inv1", { startedAt: 5, from: "0xabc", hash }, store);
    expect(loadAttempt("inv1", store)?.hash).toBe(hash);
    clearAttempt("inv1", store);
    expect(loadAttempt("inv1", store)).toBeNull();
  });
  it("ignores damaged records and never breaks when storage is blocked", () => {
    const store = memory();
    store.setItem("growtendril:payment:x", "{not json");
    expect(loadAttempt("x", store)).toBeNull();
    store.setItem("growtendril:payment:x", JSON.stringify({ startedAt: 1, from: "0x1", hash: "javascript:alert(1)" }));
    expect(loadAttempt("x", store)).toEqual({ startedAt: 1, from: "0x1" });
    const blocked = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); }, removeItem: () => { throw new Error("blocked"); } };
    expect(loadAttempt("x", blocked)).toBeNull();
    expect(() => { saveAttempt("x", { startedAt: 1, from: "0x1" }, blocked); clearAttempt("x", blocked); }).not.toThrow();
  });
});
