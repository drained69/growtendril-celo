import { walletSendOutcome } from "@/lib/payment-attempt";

/**
 * How far funding a campaign got: before anything, after the approval confirmed, once the wallet was
 * asked to set the money aside, and once it answered with that transaction.
 */
export type FundingStage = "start" | "approved" | "asked" | "sent";

/** What to tell the owner about their money after an error. Pressing the button again is always safe: the contract keeps one campaign per salt. */
export function fundingErrorNote(stage: FundingStage, error: unknown): string {
  const moved = stage === "sent" || (stage === "asked" && walletSendOutcome(error) === "unknown");
  if (moved) return " The money may already be on Celo; reload this page and press the button again. It won't be charged twice.";
  if (stage === "start") return "";
  return " No money has been set aside yet. Your wallet's permission is saved, so press the button again to finish.";
}
