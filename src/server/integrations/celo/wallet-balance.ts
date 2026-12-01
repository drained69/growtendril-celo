import { erc20Abi, type Address } from "viem";
import { CELO } from "./config";
import { assertCeloMainnet, publicClient } from "./client";
export async function celoUsdcBalanceMicro(address: string): Promise<number> {
  await assertCeloMainnet();
  const balance = await publicClient().readContract({address: CELO.usdc, abi: erc20Abi, functionName: "balanceOf", args: [address as Address]});
  const micro = Number(balance);
  if (!Number.isSafeInteger(micro)) throw new Error("Balance exceeds supported precision");
  return micro;
}
/** The wallet's CELO balance in wei, for showing on the Payout account page. Returns null if the RPC can't answer. */
export async function celoNativeWeiBalance(address: string): Promise<bigint | null> {
  try {
    await assertCeloMainnet();
    return await publicClient().getBalance({address: address as Address});
  } catch {
    return null;
  }
}
