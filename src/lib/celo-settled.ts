import { BaseError, ContractFunctionRevertedError } from "viem";

/**
 * Celo's public RPC answers from many servers, and some are a few seconds behind the others. Right
 * after a transaction confirms, the next call can reach a server that hasn't seen it yet: an approval
 * looks missing, a payment looks unpublished. These helpers ask again before believing a "no".
 * They only repeat reads and simulations, never a transaction.
 */
export interface SettledOptions { tries?: number; waitMs?: number; sleep?: (ms: number) => Promise<void> }
const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The contract's own short reason when it refused, or null when the error is something else. */
export function refusalReason(error: unknown): string | null {
  if (!(error instanceof BaseError)) return null;
  const revert = error.walk((e) => e instanceof ContractFunctionRevertedError);
  return revert instanceof ContractFunctionRevertedError ? revert.reason ?? "" : null;
}

/** Simulates until it is accepted. A refusal counts only once it has been repeated; other errors are thrown at once. */
export async function simulateSettled<T>(simulate: () => Promise<T>, { tries = 4, waitMs = 1_500, sleep = pause }: SettledOptions = {}): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await simulate();
    } catch (error) {
      if (refusalReason(error) === null || i >= tries) throw error;
      await sleep(waitMs);
    }
  }
}

/** Reads until the value is the expected one, and returns the last value read either way. */
export async function readSettled<T>(read: () => Promise<T>, expected: (value: T) => boolean, { tries = 4, waitMs = 1_500, sleep = pause }: SettledOptions = {}): Promise<T> {
  let value = await read();
  for (let i = 1; i < tries && !expected(value); i++) {
    await sleep(waitMs);
    value = await read();
  }
  return value;
}
