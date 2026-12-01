import { describe, it, expect } from "vitest";
import { authorFromUrl, htmlToText, pageBody, proofReader } from "@/server/domain/growth/open-proof";
import type { PublicTextResponse } from "@/server/security/public-http";

const res = (text: string, contentType = "application/json", status = 200): PublicTextResponse => ({ url: "", status, ok: status < 400, contentType, text, headers: {} });
function fetcher(routes: Record<string, PublicTextResponse>) {
  const seen: string[] = [];
  const fetch = (async (value: string | URL) => {
    const url = String(value); seen.push(url);
    const hit = Object.entries(routes).find(([prefix]) => url.startsWith(prefix));
    if (!hit) throw new Error("not found");
    return hit[1];
  }) as never;
  return { fetch, seen };
}

describe("proof reader", () => {
  it("knows the account behind common post links", () => {
    expect(authorFromUrl("https://x.com/Alice/status/123")).toBe("x:alice");
    expect(authorFromUrl("https://twitter.com/alice/status/123")).toBe("x:alice");
    expect(authorFromUrl("https://bsky.app/profile/alice.bsky.social/post/3k")).toBe("bluesky:alice.bsky.social");
    expect(authorFromUrl("https://www.tiktok.com/@alice/video/1")).toBe("tiktok:alice");
    expect(authorFromUrl("https://example.test/blog/post")).toBeNull();
  });
  it("reads visible words and descriptions, not scripts or styles", () => {
    const text = htmlToText(`<html><head><meta property="og:description" content="Great &amp; tasty GT-ABCDEF"><style>.a{color:#adadad}</style><script>var x="#ad"</script></head><body><p>Hello<br>world</p><a href="https://celo.growtendril.xyz/r/abcdefghjk">celo.growtendril.xyz/r/abc…</a></body></html>`);
    expect(text).toContain("Hello"); expect(text).toContain("Great & tasty GT-ABCDEF"); expect(text).toContain("/r/abcdefghjk");
    expect(text).not.toContain("#ad");
  });
  it("reads X posts from the public embed, exactly", async () => {
    const { fetch, seen } = fetcher({ "https://publish.twitter.com/oembed": res(JSON.stringify({ html: "<blockquote><p>Loved it GT-ABCDEF #ad</p></blockquote>", author_url: "https://twitter.com/Alice" })) });
    const r = await proofReader(fetch)("https://x.com/alice/status/1", "x");
    expect(r).toMatchObject({ ok: true, exact: true, author: "x:alice" });
    expect(r.ok && r.text).toContain("GT-ABCDEF");
    expect(seen[0]).toContain(encodeURIComponent("https://x.com/alice/status/1"));
  });
  it("reads Bluesky posts with their links through the public API", async () => {
    const { fetch } = fetcher({
      "https://public.api.bsky.app/xrpc/com.atproto.identity.resolveHandle": res(JSON.stringify({ did: "did:plc:abc" })),
      "https://public.api.bsky.app/xrpc/app.bsky.feed.getPosts": res(JSON.stringify({ posts: [{ author: { handle: "alice.bsky.social" }, record: { text: "Try this bakery", facets: [{ features: [{ uri: "https://celo.growtendril.xyz/r/abcdefghjk" }] }] } }] })),
    });
    const r = await proofReader(fetch)("https://bsky.app/profile/alice.bsky.social/post/3k", "bluesky");
    expect(r).toMatchObject({ ok: true, exact: true, author: "bluesky:alice.bsky.social" });
    expect(r.ok && r.text).toContain("/r/abcdefghjk");
  });
  it("treats plain pages as not exact, and failures as unreadable", async () => {
    const page = fetcher({ "https://example.test/": res("<p>A long enough review of the bakery with GT-ABCDEF</p>", "text/html") });
    expect(await proofReader(page.fetch)("https://example.test/review", "link")).toMatchObject({ ok: true, exact: false });
    const gone = fetcher({ "https://example.test/": res("Not found", "text/html", 404) });
    expect(await proofReader(gone.fetch)("https://example.test/review", "link")).toMatchObject({ ok: false });
    expect(await proofReader(fetcher({}).fetch)("https://x.com/alice/status/1", "x")).toMatchObject({ ok: false, author: "x:alice" });
  });
});

describe("what a judge gets to read", () => {
  it("reads only the post on X, not the writer's name, and doesn't trust a miss when X cut or shortened it", async () => {
    const html = (inner: string) => JSON.stringify({ author_url: "https://x.com/alice", html: `<blockquote><p lang="en">${inner}</p>&mdash; Fresh Bread (@alice) <a href="https://x.com/a">May 1</a></blockquote>` });
    const plain = await proofReader(fetcher({ "https://publish.twitter.com/oembed": res(html("Crunchy crust")) }).fetch)("https://x.com/alice/status/1", "x");
    expect(plain).toMatchObject({ ok: true, exact: true, body: "Crunchy crust" });
    const linked = await proofReader(fetcher({ "https://publish.twitter.com/oembed": res(html(`Crunchy <a href="https://t.co/abc">https://t.co/abc</a>`)) }).fetch)("https://x.com/alice/status/1", "x");
    expect(linked).toMatchObject({ ok: true, exact: false });
  });
  it("reads a video's title, channel and description, without YouTube's menus", async () => {
    const page = `<html><body><nav>Home Shorts</nav><footer>About Press Copyright</footer><script>var x={"shortDescription":"We baked it at dawn.\\nGT-ABCDEF #ad"}</script></body></html>`;
    const r = await proofReader(fetcher({ "https://www.youtube.com/oembed": res(JSON.stringify({ title: "Dawn bake", author_url: "https://www.youtube.com/@LenaBakes" })), "https://www.youtube.com/watch": res(page, "text/html") }).fetch)("https://www.youtube.com/watch?v=1", "youtube");
    expect(r).toMatchObject({ ok: true, exact: false, author: "youtube:lenabakes", body: "Dawn bake\nWe baked it at dawn.\nGT-ABCDEF #ad" });
    const noAbout = await proofReader(fetcher({ "https://www.youtube.com/watch": res(page, "text/html") }).fetch)("https://www.youtube.com/watch?v=1", "youtube");
    expect(noAbout).toMatchObject({ ok: true, author: null, body: "We baked it at dawn.\nGT-ABCDEF #ad" });
  });
  it("reads the article on a page, without menus, forms and footers", () => {
    const words = "My grandmother sliced the warm loaf while the rain hit the kitchen window and nobody said a word for a while.";
    const page = `<html><head><title>T</title></head><body><header>Menu Shop Login</header><nav>Home</nav><main><article><h1>Sunday</h1><p>${words}</p></article></main><aside>Related posts</aside><form>Subscribe</form><footer>Cookies Privacy</footer></body></html>`;
    const body = pageBody(page);
    expect(body).toContain(words); for (const junk of ["Menu", "Login", "Related", "Subscribe", "Cookies"]) expect(body).not.toContain(junk);
    // No article: the page's text, still without the furniture.
    expect(pageBody(`<body><nav>Home</nav><div>${words}</div><footer>Cookies</footer></body>`)).toBe(words);
    expect(pageBody("just words")).toBe("just words");
  });
});
