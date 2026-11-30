import { describe, expect, it, vi } from "vitest";
import { ContractFunctionExecutionError, ContractFunctionRevertedError, HttpRequestError, encodeErrorResult, parseAbi } from "viem";
import { readSettled, refusalReason, simulateSettled } from "@/lib/celo-settled";
import { fundingErrorNote } from "@/lib/open-funding";
import { CAMPAIGN_ESCROW_ABI } from "@/lib/open-campaigns";

const errorAbi = parseAbi(["error Error(string message)"]);
/** The same error viem raises when Celo refuses a simulated call with a reason string. */
const refusal = (reason: string) => new ContractFunctionExecutionError(
  new ContractFunctionRevertedError({ abi: CAMPAIGN_ESCROW_ABI as never, data: encodeErrorResult({ abi: errorAbi, errorName: "Error", args: [reason] }), functionName: "createCampaign" }),
  { abi: CAMPAIGN_ESCROW_ABI as never, functionName: "createCampaign", args: [] },
);
const sleep = vi.fn(async () => {});
const quick = { sleep };

describe("asking Celo again before believing a refusal", () => {
  it("gets past a server that hasn't seen the approval yet", async () => {
    let calls = 0;
    const simulate = async () => { if (++calls < 3) throw refusal("funding failed"); return "ready"; };
    expect(await simulateSettled(simulate, quick)).toBe("ready");
    expect(calls).toBe(3);
  });
  it("still refuses when the contract keeps saying no, with its reason", async () => {
    const simulate = vi.fn(async () => { throw refusal("funding failed"); });
    const error = await simulateSettled(simulate, quick).catch((e) => e);
    expect(refusalReason(error)).toBe("funding failed");
    expect(simulate).toHaveBeenCalledTimes(4);
  });
  it("never repeats an error that isn't a contract refusal", async () => {
    for (const problem of [new Error("boom"), new HttpRequestError({ url: "https://forno.celo.org" })]) {
      const simulate = vi.fn(async () => { throw problem; });
      await expect(simulateSettled(simulate, quick)).rejects.toBe(problem);
      expect(simulate).toHaveBeenCalledTimes(1);
      expect(refusalReason(problem)).toBeNull();
    }
  });
  it("asks once when told there is nothing recent to wait for", async () => {
    const simulate = vi.fn(async () => { throw refusal("frozen"); });
    await expect(simulateSettled(simulate, { ...quick, tries: 1 })).rejects.toThrow(/frozen/);
    expect(simulate).toHaveBeenCalledTimes(1);
  });
  it("reads until the expected value shows, and otherwise returns the last one", async () => {
    const values = [0, 0, 1, 2];
    expect(await readSettled(async () => values.shift()!, (v) => v === 1, quick)).toBe(1);
    const stuck = vi.fn(async () => 0);
    expect(await readSettled(stuck, (v) => v === 1, quick)).toBe(0);
    expect(stuck).toHaveBeenCalledTimes(4);
  });
});

describe("what the owner is told when funding a campaign fails", () => {
  const declined = { code: 4001, message: "User rejected the request." };
  it("doesn't suggest money moved when only the approval went through", () => {
    for (const note of [fundingErrorNote("approved", refusal("funding failed")), fundingErrorNote("asked", declined), fundingErrorNote("asked", { message: "insufficient funds for gas" })]) {
      expect(note).toMatch(/No money has been set aside yet/);
      expect(note).not.toMatch(/may already be on Celo/);
    }
  });
  it("warns that money may have moved once the wallet has, or may have, sent it", () => {
    for (const note of [fundingErrorNote("sent", new Error("timed out")), fundingErrorNote("asked", new Error("Failed to fetch"))]) {
      expect(note).toMatch(/may already be on Celo/);
      expect(note).toMatch(/won't be charged twice/);
    }
  });
  it("adds nothing when the wallet was never involved", () => { expect(fundingErrorNote("start", new Error("no wallet"))).toBe(""); });
});

describe("the wallet's own flow", () => {
  it("retries the check, asks the wallet once, and reports what was sent", async () => {
    vi.useFakeTimers();
    const account = `0x${"a".repeat(40)}`, hash = `0x${"b".repeat(64)}`;
    const asked: string[] = [];
    vi.stubGlobal("window", Object.assign(new EventTarget(), { ethereum: { request: async ({ method }: { method: string }) => {
      asked.push(method);
      if (method === "eth_requestAccounts") return [account];
      if (method === "eth_chainId") return "0xa4ec";
      if (method === "eth_sendTransaction") return hash;
      return null;
    } } }));
    const browser = await import("@/lib/celo-browser");
    let sims = 0;
    const simulate = vi.spyOn(browser.celoReader, "simulateContract").mockImplementation((async (request: object) => { if (++sims < 2) throw refusal("funding failed"); return { request, result: undefined }; }) as never);
    vi.spyOn(browser.celoReader, "getTransactionCount").mockResolvedValue(7);
    const wait = vi.spyOn(browser.celoReader, "waitForTransactionReceipt").mockResolvedValue({ status: "success" } as never);
    const steps: string[] = [];
    const sending = browser.sendCelo({ address: `0x${"c".repeat(40)}`, abi: parseAbi(["function go()"]) as never, functionName: "go", args: [], attribution: "0x1234", onAsk: () => steps.push("ask"), onSent: (h) => steps.push(h) });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await sending).toBe(hash);
    expect(simulate).toHaveBeenCalledTimes(2);
    expect(asked.filter((m) => m === "eth_sendTransaction")).toHaveLength(1);
    expect(steps).toEqual(["ask", hash]);
    expect(wait).toHaveBeenCalledWith(expect.objectContaining({ hash, confirmations: 2 }));
    vi.unstubAllGlobals(); vi.useRealTimers(); vi.restoreAllMocks();
  });
  it("explains a refusal in plain words", async () => {
    const { walletError } = await import("@/lib/celo-browser");
    expect(walletError(refusal("funding failed"))).toMatch(/couldn't take the USDC/);
    expect(walletError(refusal("owner only"))).toBe("The contract on Celo refused this: owner only.");
    expect(walletError({ code: 4001 })).toMatch(/declined/);
  });
});
