import { describe, expect, it } from "vitest";
import { fit, formatAlert, formatBrief, tgEsc, visibleLength } from "../src/telegram";
import type { AiBrief } from "../src/types";

const brief = (over: Partial<AiBrief> = {}): AiBrief => ({
  id: "2026-12-22-08", createdAt: Date.UTC(2026, 11, 22, 1, 30), model: "qwen4-35b-a3b-mlx@8bit",
  title: "Agent <AI> & ngân hàng", lede: "Mở đầu.",
  items: [{ text: "Điểm một.", links: [{ n: "A", u: "https://a.example.com/x?y=1&z=2", k: "k1" }, { n: "B", u: "javascript:alert(1)", k: "k2" }] }],
  watch: ["Theo dõi X"], actions: ["Rà soát Y"], ...over,
});

describe("Telegram messages", () => {
  it("formats the brief as Telegram HTML with escaped text and safe links", () => {
    const text = formatBrief(brief());
    expect(text).toContain("<b>Agent &lt;AI&gt; &amp; ngân hàng</b>");
    expect(text).toContain('1. Điểm một. (<a href="https://a.example.com/x?y=1&amp;z=2">nguồn 1</a> · nguồn 2)');
    expect(text).not.toContain("javascript:");
    expect(text).toContain("08:30");
    expect(text).not.toContain("Qwen");
    expect(text).toContain("• Rà soát Y");
  });

  it("stays under Telegram's 4096-character limit without cutting a tag", () => {
    const items = Array.from({ length: 8 }, (_, i) => ({ text: `${i} ${"chữ ".repeat(250)}`, links: [{ n: "A", u: "https://a.example.com", k: "k" }] }));
    const text = formatBrief(brief({ items }));
    expect(visibleLength(text)).toBeLessThanOrEqual(4096);
    expect(text.trimEnd().endsWith("</a>")).toBe(true);
    expect((text.match(/<a /g) ?? []).length).toBe((text.match(/<\/a>/g) ?? []).length);
  });

  it("counts only visible text, so long link URLs do not crowd out the content", () => {
    expect(visibleLength('<b>a&amp;b</b> <a href="https://example.com/very/long">x</a>')).toBe(5);
    const url = `https://example.com/${"p".repeat(300)}`;
    const items = Array.from({ length: 6 }, (_, i) => ({ text: `${i} ${"chữ ".repeat(80)}`, links: [{ n: "A", u: url, k: "k" }, { n: "B", u: url, k: "k" }] }));
    const text = formatBrief(brief({ items }));
    expect(text).toContain("• Rà soát Y");
    expect(text).toContain("• Theo dõi X");
  });

  it("drops a section heading left without its lines by the cut", () => {
    const text = fit(["x".repeat(4000), "", "<b>Gợi ý</b>", "• " + "y".repeat(200)], ["<a href=\"https://e.com\">Xem</a>"]);
    expect(text).not.toContain("Gợi ý");
    expect(text.endsWith("x\n\n<a href=\"https://e.com\">Xem</a>")).toBe(true);
  });

  it("formats an urgent story with its source and why it matters", () => {
    const text = formatAlert({ key: "k", url: "https://x.example.com", title: "Exchange exploited", titleVi: "Exchange bị khai thác", summary: "Tóm <tắt>.", why: "Vá ngay.", kind: "security", source: "sec-kev" });
    expect(text).toMatch(/^🚨 <b>Cần hành động<\/b> · Bảo mật · /);
    expect(text).toContain("<b>Exchange bị khai thác</b>");
    expect(text).toContain("Tóm &lt;tắt&gt;.");
    expect(text).toContain("<b>Vì sao quan trọng:</b> Vá ngay.");
  });

  it("escapes quotes for attributes", () => expect(tgEsc('a"b<c')).toBe("a&quot;b&lt;c"));
});
