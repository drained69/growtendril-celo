"use client";
import { useEffect, useState } from "react";
import { Wallet } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { setWalletPicker } from "@/lib/wallet-connect";
import type { BrowserWallet } from "@/lib/wallet-sign";

type Ask = { wallets: BrowserWallet[]; answer: (w: BrowserWallet | null) => void };

/** Asks which wallet to use when several are installed. Mounted once, for the whole app. */
export function WalletPicker() {
  const [ask, setAsk] = useState<Ask | null>(null);
  useEffect(() => setWalletPicker((wallets) => new Promise((resolve) => setAsk((open) => {
    // A second action can't take over a question already on screen.
    if (open) { resolve(null); return open; }
    return { wallets, answer: resolve };
  }))), []);
  const answer = (w: BrowserWallet | null) => { ask?.answer(w); setAsk(null); };
  return (
    <Dialog open={!!ask} onClose={() => answer(null)} size="sm" title="Which wallet?" description="You have more than one. This action uses only the one you choose.">
      <div className="space-y-2">
        {ask?.wallets.map((w) => <Button key={w.id} variant="secondary" className="w-full" icon={<Wallet />} onClick={() => answer(w)}>{w.name}</Button>)}
      </div>
    </Dialog>
  );
}
