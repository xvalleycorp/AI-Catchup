import { describe, expect, it } from "vitest";
import { decodeEntities, htmlToText, markdownToText, specialSource } from "../agent/extract.mjs";
import { envValue, parseJsonReply, pickModel } from "../agent/catchup-agent.mjs";
import { analysisMessages } from "../agent/prompts.mjs";

const para = (s) => `<p>${s} ${"chi tiết ".repeat(60)}</p>`;

describe("choosing the model", () => {
  const m = (id, state = "not-loaded", type = "llm") => ({ id, state, type });
  it("takes the exact id even when it is asleep and a sibling is loaded", () => {
    expect(pickModel([m("qwen4-35b-a3b-mlx@4bit", "loaded"), m("qwen4-35b-a3b-mlx@8bit")], "qwen4-35b-a3b-mlx@8bit").id).toBe("qwen4-35b-a3b-mlx@8bit");
  });
  it("prefers a loaded match for a partial name, and reports a missing model", () => {
    expect(pickModel([m("qwen4-35b@4bit"), m("Qwen4-35b@8bit", "loaded")], "qwen4-35b").id).toBe("Qwen4-35b@8bit");
    expect(pickModel([m("gemma", "loaded")], "qwen4")).toBeNull();
  });
});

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

describe("outbound request guard", async () => {
  const { assertPublicUrl, guardedFetch, isPrivateAddress } = await import("../agent/net-guard.mjs");
  const pub = async () => [{ address: "93.184.216.34", family: 4 }];
  const to = (address) => async () => [{ address, family: address.includes(":") ? 6 : 4 }];

  it("classifies private and public addresses", () => {
    for (const ip of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254", "100.64.0.1", "100.100.100.100", "0.0.0.0", "::1", "::", "fe80::1", "fd00::1", "::ffff:127.0.0.1", "::ffff:7f00:1"]) {
      expect(isPrivateAddress(ip), ip).toBe(true);
    }
    for (const ip of ["93.184.216.34", "8.8.8.8", "172.32.0.1", "100.128.0.1", "2606:4700:4700::1111"]) {
      expect(isPrivateAddress(ip), ip).toBe(false);
    }
  });

  it("refuses internal targets before any request is made", async () => {
    for (const url of [
      "http://127.0.0.1:1235/v1/models", "http://localhost/", "http://192.168.1.1/", "http://[::1]/", "http://169.254.169.254/latest/meta-data/",
      "https://nas.local/", "https://router/", "https://example.com:8080/", "ftp://example.com/", "file:///etc/passwd", "https://user:pw@example.com/", "http://2130706433/",
    ]) {
      await expect(assertPublicUrl(url, pub), url).rejects.toThrow();
    }
    await expect(assertPublicUrl("https://example.com/a", pub)).resolves.toBeInstanceOf(URL);
  });

  it("refuses a public name that resolves to a private address", async () => {
    await expect(assertPublicUrl("https://rebind.example.com/", to("192.168.1.10"))).rejects.toThrow(/nội bộ/);
    await expect(assertPublicUrl("https://rebind.example.com/", to("fd12::1"))).rejects.toThrow(/nội bộ/);
  });

  it("re-validates every redirect and never follows one to the local network", async () => {
    const seen = [];
    const fetcher = async (url) => {
      seen.push(url);
      return new Response(null, { status: 302, headers: { location: "http://127.0.0.1:1235/v1/models" } });
    };
    await expect(guardedFetch("https://example.com/story", {}, { fetcher, resolve: pub })).rejects.toThrow(/bị chặn|Không đọc/);
    expect(seen).toEqual(["https://example.com/story"]);
  });

  it("drops credentials when a redirect leaves the original host, and stops redirect loops", async () => {
    const calls = [];
    const fetcher = async (url, init) => {
      calls.push({ url, auth: init.headers.Authorization });
      return url.includes("api.example.com")
        ? new Response(null, { status: 302, headers: { location: "https://other.example.org/x" } })
        : new Response("ok");
    };
    const res = await guardedFetch("https://api.example.com/r", { headers: { Authorization: "Bearer t" } }, { fetcher, resolve: pub });
    expect(await res.text()).toBe("ok");
    expect(calls).toEqual([{ url: "https://api.example.com/r", auth: "Bearer t" }, { url: "https://other.example.org/x", auth: undefined }]);
    const loop = async () => new Response(null, { status: 301, headers: { location: "/again" } });
    await expect(guardedFetch("https://example.com/", {}, { fetcher: loop, resolve: pub })).rejects.toThrow(/chuyển hướng/);
  });

  it("bounds the markup given to the readability pass", () => {
    const started = Date.now();
    htmlToText("<p>".repeat(1_000_000));
    expect(Date.now() - started).toBeLessThan(15_000);
  }, 20_000);
});
