import { describe, expect, it } from "vitest";
import { decodeEntities, htmlToText, markdownToText, specialSource } from "../agent/extract.mjs";
import { envValue, parseJsonReply } from "../agent/catchup-agent.mjs";
import { analysisMessages } from "../agent/prompts.mjs";

const para = (s) => `<p>${s} ${"chi tiết ".repeat(60)}</p>`;

describe("reading an article", () => {
  it("keeps the article body and drops page chrome", () => {
    const html = `<html><head><meta property="og:description" content="Mô tả &amp; tóm lược"><script>var x=1</script></head>
      <body><nav><p>${"Menu link ".repeat(10)}</p></nav><article><h2>Bối cảnh</h2>${para("Đoạn một.")}${para("Đoạn hai.")}</article>
      <footer><p>${"Bản quyền ".repeat(10)}</p></footer></body></html>`;
    const { text, description } = htmlToText(html);
    expect(description).toBe("Mô tả & tóm lược");
    expect(text).toMatch(/^## Bối cảnh\nĐoạn một\./);
    expect(text).not.toMatch(/Menu link|Bản quyền|var x/);
  });

  it("decodes entities and cleans markdown sources", () => {
    expect(decodeEntities("a&nbsp;&#8212;&#x41;&bogus;")).toBe("a —A&bogus;");
    expect(markdownToText("---\nlicense: mit\n---\n# T\n\n![badge](x.svg) [link](http://x)\n \n \n \ntext")).toBe("# T\n\nlink\n\ntext");
  });

  it("goes to the clean source of known hosts", () => {
    expect(specialSource("https://github.com/acme/llm")).toEqual({ kind: "gh-readme", url: "https://api.github.com/repos/acme/llm/readme" });
    expect(specialSource("https://github.com/acme/llm/releases/tag/v1.2.0")?.kind).toBe("gh-release");
    expect(specialSource("https://huggingface.co/acme/model-7b")?.kind).toBe("hf-card");
    expect(specialSource("https://huggingface.co/papers/2512.01234")?.url).toContain("id_list=2512.01234");
    expect(specialSource("https://arxiv.org/pdf/2512.01234v2.pdf")?.url).toContain("id_list=2512.01234");
    expect(specialSource("https://huggingface.co/blog/post")).toBeNull();
    expect(specialSource("https://example.com/news")).toBeNull();
  });
});

describe("configuration pasted by hand", () => {
  it.each([" abc ", '"abc"', "“abc”", "abc\r", "AGENT_TOKEN=abc", " AGENT_TOKEN=AGENT_TOKEN=abc "])("reads %j as abc", (raw) => expect(envValue("AGENT_TOKEN", raw)).toBe("abc"));
});

describe("talking to the model", () => {
  it("finds the JSON in a reply wrapped in reasoning or fences", () => {
    expect(parseJsonReply('<think>hmm {"no":1}</think>```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(() => parseJsonReply("không có")).toThrow();
  });

  it("says when only the feed text could be read", () => {
    const job = { sourceName: "X", lane: "news", title: "T", publishedAt: 0, feedText: "intro", mustReasons: ["r"] };
    expect(analysisMessages(job, { text: "", full: false })[1].content).toContain("Không đọc được bài gốc");
    expect(analysisMessages(job, { text: "abc", full: true })[1].content).toContain("Nội dung bài");
  });
});
