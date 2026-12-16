import { describe, expect, it } from "vitest";
import { clean, cleanBrief, cleanResult, sessionId } from "../src/agent-api";
import { renderPage, modelLabel } from "../src/render";
import { buildSnapshot, IMPACT_REASON, resolveBrief } from "../src/snapshot";

const NOW = Date.UTC(2026, 11, 16, 3);
const item = (over: Record<string, unknown>) => ({
  id: "i", source: "hn", url_key: "k", title: "T", url: "https://a.com", summary: null, published_at: NOW - 3_600_000, first_seen: NOW - 3_600_000,
  last_seen: NOW - 3_600_000, metric: null, discuss_url: null, topics: "[]", base_score: 30, reasons: "[]", ...over,
});
const build = (items: ReturnType<typeof item>[]) => buildSnapshot(items as never, [], NOW, NOW);
const ai = (over: Record<string, unknown> = {}) => ({
  ai_summary: "Tóm tắt tiếng Việt.", ai_title: "Tiêu đề Việt", ai_points: '["Ý 1","Ý 2"]', ai_why: "Vì ngân hàng cần.", ai_impact: 3,
  ai_kind: "launch", ai_entities: '["OpenAI"]', ai_full: 1, ...over,
});

describe("cleaning what the model wrote", () => {
  it("strips reasoning, control characters and caps length", () => {
    expect(clean("<think>secret</think>  Xin\u0007 chào\n\n bạn ", 100)).toBe("Xin chào bạn");
    expect(clean("a".repeat(50), 10)).toHaveLength(10);
    expect(clean(42, 10)).toBeNull();
  });

  it("accepts a full analysis and bounds every field", () => {
    const r = cleanResult({ key: "abc123", summary: "Một câu.", points: ["a", "a", "b", 3, "c", "d", "e", "f"], impact: 9, kind: "hack", entities: "x", readFull: true });
    expect(r).toMatchObject({ status: "ok", impact: null, kind: "other", entities: "[]", readFull: 1 });
    expect(JSON.parse(r!.points)).toEqual(["a", "b", "c", "d", "e"]);
  });

  it("records a failure when there is no summary, and rejects bad keys", () => {
    expect(cleanResult({ key: "abc123", ok: false, error: "HTTP 403" })).toMatchObject({ status: "failed", error: "HTTP 403" });
    expect(cleanResult({ key: "abc123", summary: "   " })).toMatchObject({ status: "failed" });
    expect(cleanResult({ key: "'; DROP TABLE items; --", summary: "x" })).toBeNull();
  });

  it("needs a title, a lede and at least one point for a brief", () => {
    expect(cleanBrief({ title: "T", lede: "L", items: [] })).toBeNull();
    const b = cleanBrief({ title: "T", lede: "L", items: [{ text: "x", refs: ["k1abc", "bad key!"] }], watch: ["w"] });
    expect(b).toEqual({ title: "T", lede: "L", items: [{ text: "x", refs: ["k1abc"] }], watch: ["w"], actions: [] });
  });

  it("names a session by the Vietnam date and hour of its scan", () => {
    expect(sessionId(Date.UTC(2026, 11, 16, 1, 0, 5))).toBe("2026-12-16-08");
    expect(sessionId(Date.UTC(2026, 11, 15, 17, 30))).toBe("2026-12-16-00");
  });
});

describe("readings in the snapshot", () => {
  it("attaches the reading to the story and keeps it when sources merge", () => {
    const s = build([
      item({ id: "a", source: "openai", reasons: '["OpenAI công bố"]', base_score: 50 }),
      item({ id: "b", source: "hn", ...ai() }),
    ]);
    expect(s.must[0]?.ai).toMatchObject({ sum: "Tóm tắt tiếng Việt.", pts: ["Ý 1", "Ý 2"], imp: 3, full: true, ent: ["OpenAI"] });
  });

  it("lets a top-impact reading make a story must-see, but not for security news outside AI", () => {
    const s = build([
      item({ id: "a", url_key: "1", title: "Bank regulator issues AI rules", source: "finextra", ...ai({ ai_impact: 5 }) }),
      item({ id: "b", url_key: "2", title: "Exchange zero-day", source: "sec-thn", ...ai({ ai_impact: 5 }) }),
    ]);
    expect(s.must.map((r) => r.id)).toEqual(["a"]);
    expect(s.must[0]?.reasons).toContain(IMPACT_REASON);
  });

  it("ranks a higher-impact story above an otherwise equal one", () => {
    const s = build([
      item({ id: "a", url_key: "1", title: "Story A", source: "verge", ...ai({ ai_impact: 2 }) }),
      item({ id: "b", url_key: "2", title: "Story B", source: "verge", ...ai({ ai_impact: 4 }) }),
    ]);
    expect(s.lanes.news.map((r) => r.id)).toEqual(["b", "a"]);
  });

  it("resolves brief references to links and drops unknown or unsafe ones", () => {
    const items = [item({ url_key: "k1", title: "One", ...ai() }), item({ id: "j", url_key: "k2", url: "javascript:x" })] as never;
    const b = resolveBrief("2026-12-16-08", NOW, "qwen3.8-27b", { title: "T", lede: "L", items: [{ text: "x", refs: ["k1", "k2", "zz"] }], watch: [], actions: [] }, items);
    expect(b.items[0]?.links).toEqual([{ n: "Tiêu đề Việt", u: "https://a.com", k: "k1" }]);
  });
});

describe("readings on the page", () => {
  it("shows the brief, summaries and impact as words, and labels them as written by AI", () => {
    const s = build([item({ id: "a", source: "openai", reasons: '["OpenAI công bố"]', ...ai({ ai_impact: 4 }) })]);
    s.brief = resolveBrief("2026-12-16-08", NOW, "qwen4-35b", { title: "Ngày của agent", lede: "Mở đầu.", items: [{ text: "Điểm 1", refs: ["k"] }], watch: ["Theo dõi X"], actions: ["Rà soát Y"] }, [item(ai())] as never);
    const html = renderPage(s, NOW);
    expect(html).toContain("<h1>Ngày của agent</h1>");
    expect(html).toContain('<p class="deck">Mở đầu.</p>');
    expect(html).toContain('class="brief-items"');
    expect(html).toContain('class="ai-sum">Tóm tắt tiếng Việt.');
    expect(html).toContain('class="imp imp-4"');
    expect(html).toContain(">Quan trọng<");
    expect(html).toContain("Qwen 4 35B");
    expect(html).toContain("có thể sai sót");
    expect(html).toContain('data-ai="a"');
    const data = JSON.parse(html.split('<script type="application/json" id="ai-data">')[1]!.split("</script>")[0]!);
    expect(data.a).toMatchObject({ ti: "T", u: "https://a.com", s: "OpenAI", imp: 4 });
  });

  it("does not let model text break out of the embedded data or the markup", () => {
    const s = build([item({ id: "a", ...ai({ ai_summary: "</script><img src=x onerror=alert(1)>" }) })]);
    const html = renderPage(s, NOW);
    expect(html).not.toContain("</script><img");
    expect(html).not.toContain("<img src=x");
  });

  it("keeps the page as before when nothing has been read yet", () => {
    const html = renderPage(build([item({ source: "openai", reasons: '["x"]' })]), NOW);
    expect(html).not.toContain('id="ai-data"');
    expect(html).not.toContain('class="brief"');
  });

  it("shortens model names for the byline", () => {
    expect(modelLabel("qwen3.8-27b")).toBe("Qwen 3.8 27B");
    expect(modelLabel("qwen4-35b")).toBe("Qwen 4 35B");
    expect(modelLabel("qwen/qwen4-35b-a3b@8bit")).toBe("Qwen 4 35B");
    expect(modelLabel("Qwen4-35B-Instruct-MLX-8bit")).toBe("Qwen 4 35B");
    expect(modelLabel("gemma-4")).toBe("gemma-4");
  });
});
