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
