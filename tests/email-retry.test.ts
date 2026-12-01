import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { DB } from "@/server/db/client";

process.env.PGLITE_DIR = "memory://";
let db: DB, sendEmail: typeof import("@/server/integrations/email").sendEmail, s: typeof import("@/server/db/schema");
beforeAll(async () => {
  const client = await import("@/server/db/client"); db = await client.getDb(); s = client.schema; ({ sendEmail } = await import("@/server/integrations/email"));
  process.env.RESEND_API_KEY = "test"; process.env.EMAIL_FROM = "GrowTendril <hello@example.test>";
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });
const answer = (status: number, body: object = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const message = { to: "a@example.test", kind: "campaign_update" as const, subject: "Results", text: "Hello" };

describe("email when the provider is busy", () => {
  it("tries again instead of losing the message, and sends it once", async () => {
    vi.useFakeTimers();
    const replies = [answer(429), answer(429), answer(200, { id: "m1" })], fetch = vi.fn(async () => replies.shift()!);
    vi.stubGlobal("fetch", fetch);
    const sending = sendEmail(db, message); await vi.advanceTimersByTimeAsync(5_000);
    expect(await sending).toEqual({ delivered: true, mode: "resend" }); expect(fetch).toHaveBeenCalledTimes(3);
    expect((await db.select().from(s.emailLog)).map((m) => m.status)).toEqual(["sent"]);
  });
  it("gives up after a few tries, and never repeats any other error", async () => {
    vi.useFakeTimers();
    const busy = vi.fn(async () => answer(429, { message: "Too many requests" })); vi.stubGlobal("fetch", busy);
    const failing = sendEmail(db, message).catch((e: Error) => e.message); await vi.advanceTimersByTimeAsync(20_000);
    expect(await failing).toMatch(/Too many requests/); expect(busy).toHaveBeenCalledTimes(5);
    const bad = vi.fn(async () => answer(422, { message: "Bad address" })); vi.stubGlobal("fetch", bad);
    await expect(sendEmail(db, message)).rejects.toThrow(/Bad address/); expect(bad).toHaveBeenCalledTimes(1);
  });
});
