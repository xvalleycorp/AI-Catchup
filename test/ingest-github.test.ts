import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchSource } from "../src/ingest";
import { SOURCE_BY_ID } from "../src/sources";

const repo = { html_url: "https://github.com/example/agent", full_name: "example/agent", description: "An AI agent", stargazers_count: 500, created_at: "2026-12-20T00:00:00Z", pushed_at: "2026-12-21T00:00:00Z", language: "Python", topics: ["llm"] };

afterEach(() => vi.unstubAllGlobals());

describe("GitHub sources", () => {
  it("retries without the token when GitHub rejects it", async () => {
    const seen: (string | undefined)[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
      const auth = (init.headers as Record<string, string>).Authorization;
      seen.push(auth);
      return auth ? new Response("Bad credentials", { status: 401 }) : Response.json({ items: [repo] });
    }));
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const items = await fetchSource(SOURCE_BY_ID.get("gh-new")!, { GITHUB_TOKEN: "expired" } as unknown as Env, Date.UTC(2026, 11, 22));
    expect(seen).toEqual(["Bearer expired", undefined]);
    expect(items.length).toBe(1);
  });

  it("does not retry other errors", async () => {
    const f = vi.fn(async () => new Response("", { status: 403 }));
    vi.stubGlobal("fetch", f);
    await expect(fetchSource(SOURCE_BY_ID.get("gh-new")!, { GITHUB_TOKEN: "t" } as unknown as Env, Date.UTC(2026, 11, 22))).rejects.toThrow("HTTP 403");
    expect(f).toHaveBeenCalledTimes(1);
  });
});

describe("release feeds", () => {
  it("treats a feed of only pre-releases as quiet, not broken", async () => {
    const entry = (v: string) => `<entry><id>${v}</id><updated>2026-12-22T04:00:00Z</updated><link rel="alternate" href="https://github.com/openai/codex/releases/tag/${v}"/><title>${v}</title></entry>`;
    const xml = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom">${entry("rust-v0.180.0-alpha.22")}${entry("rust-v0.180.0-alpha.21")}</feed>`;
    vi.stubGlobal("fetch", vi.fn(async () => new Response(xml)));
    await expect(fetchSource(SOURCE_BY_ID.get("rel-openai-codex")!, {} as Env, Date.UTC(2026, 11, 22))).resolves.toEqual([]);
  });

  it("still reports an empty page that has no entries", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("<html>moved</html>")));
    await expect(fetchSource(SOURCE_BY_ID.get("rel-openai-codex")!, {} as Env, Date.UTC(2026, 11, 22))).rejects.toThrow("Không đọc được");
  });
});
