import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import type { DB } from "@/server/db/client";
import type { PageText } from "@/server/domain/intel/crawl";

process.env.PGLITE_DIR = "memory://";
delete process.env.DATABASE_URL;

const net = vi.hoisted(() => ({ reads: [] as string[], page: null as unknown, prompts: [] as string[], user: { id: "founder", email: "f@example.test", name: "Founder", emailVerified: true, isGuest: false } }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set: () => undefined }), headers: async () => new Headers({ "x-forwarded-for": `10.0.0.${Math.floor(Math.random() * 250)}` }) }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw Object.assign(new Error("redirect"), { to }); } }));
vi.mock("@/server/auth/current", async (o) => ({ ...(await o<object>()), currentUser: async () => net.user }));
vi.mock("@/server/jobs/worker", () => ({ kickWorker: () => undefined }));
vi.mock("@/server/actions/_common", async (o) => ({ ...(await o<object>()), limited: async () => undefined }));
vi.mock("@/server/domain/intel/crawl", async (o) => ({ ...(await o<object>()), readPage: async (url: string) => { net.reads.push(url); return net.page as PageText; } }));
vi.mock("@/server/integrations/llm", async (o) => ({ ...(await o<object>()), aiStructured: async (a: { user: string }) => { net.prompts.push(a.user); return { data: null, error: "AI off" }; } }));

let db: DB;
let s: typeof import("@/server/db/schema");
let actions: typeof import("@/server/actions/onboarding");
const blocked = (note: string) => ({ url: "https://shop.example.com/", ok: false, headings: [], text: "", note });
const COPY = "Home\nShop\nSign in\nCart (0)\nHome\nWe roast small-batch coffee in Leeds and post it to your door every Friday.\nSubscriptions start at 12 pounds a month and you can pause whenever you like.\n";
const form = (v: Record<string, string>) => { const f = new FormData(); for (const [k, x] of Object.entries(v)) f.set(k, x); return f; };
const workspaces = () => db.select().from(s.projects).where(eq(s.projects.ownerId, "founder"));

beforeAll(async () => {
  const client = await import("@/server/db/client");
  db = await client.getDb();
  s = client.schema;
  await db.insert(s.users).values({ id: "founder", email: "f@example.test", name: "Founder", passwordHash: "x", emailVerifiedAt: new Date() });
  actions = await import("@/server/actions/onboarding");
});
beforeEach(() => { net.reads = []; net.prompts = []; });

describe("setting up from a website that can't be read", () => {
  it.each([["HTTP 403"], ["HTTP 401"], ["HTTP 429"], ["disallowed by robots.txt"], ["getaddrinfo ENOTFOUND"]])("asks for the text instead of giving up (%s), and creates nothing", async (note) => {
    net.page = blocked(note);
    const before = (await workspaces()).length;
    expect(await actions.quickStartAction(null, form({ url: "shop.example.com" }))).toMatchObject({ ok: false, code: "SITE_UNREADABLE" });
    expect((await workspaces()).length).toBe(before);
  });

  it("asks for the text when the page only renders in a browser", async () => {
    net.page = { url: "https://shop.example.com/", ok: true, headings: [], text: "Loading", links: [] };
    expect(await actions.quickStartAction(null, form({ url: "shop.example.com" }))).toMatchObject({ ok: false, code: "SITE_UNREADABLE" });
  });

  it("builds the workspace from pasted text without asking the site again", async () => {
    net.page = blocked("HTTP 403");
    await expect(actions.quickStartAction(null, form({ url: "shop.example.com", audience: "consumers", pasted: COPY }))).rejects.toMatchObject({ to: "/app?welcome=quick" });
    expect(net.reads).toEqual([]);
    const [project] = (await workspaces()).slice(-1);
    expect(project).toMatchObject({ name: "Shop", website: "https://shop.example.com/" });
    expect(project.description).toMatch(/^We roast small-batch coffee in Leeds/);
    const [profile] = await db.select().from(s.productProfiles).where(eq(s.productProfiles.projectId, project.id));
    expect(profile.audience).toBe("consumers");
    // Shown to the owner as their own text, never as a page we read.
    expect(profile.crawledSources).toEqual([{ url: "https://shop.example.com/", ok: true, note: "text you pasted" }]);
    expect(net.prompts[0]).toContain("Subscriptions start at 12 pounds");
    const logs = await db.select().from(s.auditLogs).where(eq(s.auditLogs.projectId, project.id));
    expect(logs.find((l) => l.action === "workspace.quickstart")?.data).toMatchObject({ pasted: true });
  });

  it("accepts one plain sentence, and text a database can't store as is", async () => {
    await expect(actions.quickStartAction(null, form({ url: "two.example.com", pasted: "Dog grooming at home in\u0000 Bristol, weekends" }))).rejects.toMatchObject({ to: "/app?welcome=quick" });
    const [project] = (await db.select().from(s.projects).where(eq(s.projects.website, "https://two.example.com/")));
    expect(project.description).toBe("Dog grooming at home in Bristol, weekends");
  });

  it("caps a very long paste instead of failing", async () => {
    await expect(actions.quickStartAction(null, form({ url: "three.example.com", pasted: `We sell handmade oak furniture to families across the north of England. ${"oak table ".repeat(20_000)}` }))).rejects.toMatchObject({ to: "/app?welcome=quick" });
    const [project] = await db.select().from(s.projects).where(eq(s.projects.website, "https://three.example.com/"));
    expect(project.description!.length).toBeLessThanOrEqual(500);
  });

  it("turns down text too short to be useful, and private addresses even with text", async () => {
    expect(await actions.quickStartAction(null, form({ url: "shop.example.com", pasted: "coffee" }))).toMatchObject({ ok: false, error: expect.stringMatching(/Paste a little more/) });
    for (const url of ["localhost", "127.0.0.1", "http://169.254.169.254/latest", "router.lan"]) {
      expect((await actions.quickStartAction(null, form({ url, pasted: COPY }))).ok).toBe(false);
    }
  });

  it("still reads a website that can be read, and ignores an empty paste box", async () => {
    net.page = { url: "https://open.example.com/", ok: true, title: "Open Bakery", description: "Fresh sourdough delivered weekly to homes in Austin.", headings: ["Sourdough, weekly"], text: "Fresh sourdough delivered weekly. ".repeat(10), links: [] };
    await expect(actions.quickStartAction(null, form({ url: "open.example.com", pasted: "   " }))).rejects.toMatchObject({ to: "/app?welcome=quick" });
    expect(net.reads).toEqual(["https://open.example.com/"]);
  });

  it("takes an address without https:// step by step", async () => {
    net.page = blocked("HTTP 403");
    expect(await actions.onboardProductAction(null, form({ name: "Shop", website: "www.shop4.example.com", description: "Weekly coffee by post." }))).toMatchObject({ ok: true });
    expect((await db.select().from(s.projects).where(eq(s.projects.website, "https://www.shop4.example.com/"))).length).toBe(1);
  });
});

describe("pasted page text", () => {
  it("keeps sentences, drops repeats and menu noise from the description", async () => {
    const { pastedPage } = await import("@/server/domain/intel/site");
    const page = pastedPage("https://shop.example.com/", COPY.replace(/\n/g, "\r\n"));
    expect(page.text.match(/^Home$/gm)).toHaveLength(1);
    expect(page.description).toMatch(/^We roast .* Friday\. Subscriptions start/);
    expect(page.description).not.toMatch(/Cart|Sign in/);
  });
});
