import { describe, expect, it } from "vitest";
import { BANK_THEMES, BANKS, canonicalUrl, classify, classifyThreat, classifyVnFinance, decayed, entitiesIn, isAiRelated, isVnFinanceRow, orgsOf, sectorsOf, topicsOf } from "../src/rules";
import type { Source } from "../src/types";

const src = (over: Partial<Source>): Source => ({ id: "x", name: "X", lane: "news", tier: 2, kind: "rss", url: "https://x", ...over });

describe("isAiRelated", () => {
  it.each(["Claude Code ships hooks", "New LLM benchmark", "The AI bubble", "Running gguf files locally"])("keeps %s", (t) => expect(isAiRelated(t)).toBe(true));
  it.each(["Libghostty 1.0", "RealPage rent-pricing case", "Said to wait", "Rails 8 released", "Thai food in Hanoi"])("drops %s", (t) => expect(isAiRelated(t)).toBe(false));
});

describe("classify", () => {
  const lab = src({ name: "OpenAI", lane: "labs", tier: 1 });

  it("flags a lab release as must-see and explains why", () => {
    const c = classify({ title: "Introducing GPT-5.5", url: "https://x" }, lab);
    expect(c.reasons).toEqual(["OpenAI công bố"]);
    expect(c.topics).toContain("models");
  });

  it("does not promote lab marketing", () => {
    const c = classify({ title: "How Acme uses ChatGPT to launch faster", url: "https://x" }, lab);
    expect(c.reasons).toEqual([]);
  });

  it("promotes on signal only past the threshold", () => {
    const hn = src({ kind: "hn", aiFilter: true, lane: "community" });
    expect(classify({ title: "LLM thing", url: "https://x", signal: 299 }, hn).reasons).toEqual([]);
    expect(classify({ title: "LLM thing", url: "https://x", signal: 300 }, hn).reasons).toEqual(["300 điểm trên Hacker News"]);
  });

  it("does not promote a customer story or a weekly total at the daily threshold", () => {
    expect(classify({ title: "Cult.fit builds operational muscle with Codex", url: "https://x" }, lab).reasons).toEqual([]);
    const week = src({ id: "gh-trend-week", kind: "gh-trending", lane: "github" });
    expect(classify({ title: "a/b", url: "https://x", signal: 8000 }, week).reasons).toEqual([]);
    expect(classify({ title: "a/b", url: "https://x", signal: 12000 }, week).reasons).toEqual(["+12,000 sao trong tuần"]);
  });

  it("puts what an architect must act on first", () => {
    const news = src({ name: "The Verge", lane: "news", tier: 3 });
    const deal = classify({ title: "OpenAI valued at $1.25 trillion, as rival Anthropic nears its IPO", url: "https://x" }, news);
    expect(deal.reasons).toEqual(["Thương vụ lớn"]);
    expect(deal.baseScore).toBeGreaterThan(classify({ title: "Some AI opinion piece", url: "https://x" }, news).baseScore + 15);
    const hn = src({ kind: "hn", aiFilter: true, lane: "community" });
    expect(classify({ title: "Claude Code sends your email address to websites", url: "https://x", signal: 120 }, hn).reasons).toEqual(["Rủi ro bảo mật"]);
    const fsb = src({ name: "FSB", lane: "industry", sector: "banking" });
    expect(classify({ title: "FSB finalises sound practices for the responsible adoption of AI", url: "https://x" }, fsb).reasons).toEqual(["Quy định & giám sát"]);
    const fin = src({ name: "Finextra", lane: "industry", sector: "banking" });
    expect(classify({ title: "BMO launches AI agent to help credit card customers", url: "https://x" }, fin).reasons).toEqual(["Ngân hàng triển khai AI"]);
  });

  it("promotes high and critical vulnerabilities only", () => {
    const sec = src({ kind: "gh-advisory", lane: "security" });
    expect(classify({ title: "vLLM: pickle RCE", url: "https://x", signal: 98 }, sec).reasons).toEqual(["Lỗ hổng nghiêm trọng"]);
    expect(classify({ title: "MCP SDK: DoS", url: "https://x", signal: 75 }, sec).reasons).toEqual(["Lỗ hổng mức cao"]);
    expect(classify({ title: "vLLM: CORS default", url: "https://x", signal: 34 }, sec).reasons).toEqual([]);
  });

  it("ignores popular community fine-tunes and papers", () => {
    const hf = src({ kind: "hf-models", lane: "models" });
    expect(classify({ title: "ccore/Qwen3.5-4B-3D-Coder", url: "https://x", signal: 415 }, hf).reasons).toEqual([]);
    expect(classify({ title: "moonshotai/Kimi-K3.1-Pro", url: "https://x", signal: 1023 }, hf).reasons).toEqual(["Model mở mới từ lab lớn"]);
    const papers = src({ kind: "hf-papers", lane: "papers" });
    expect(classify({ title: "SLA: Scaling robots", url: "https://x", signal: 150 }, papers).reasons).toEqual([]);
  });

  it("flags a named Gemini tier and drops HF re-uploads", () => {
    const deepmind = src({ name: "Google DeepMind", lane: "labs", tier: 1 });
    expect(classify({ title: "Gemini Omni 1.2 Flash: fast clips", url: "https://x" }, deepmind).reasons).toHaveLength(1);
    expect(classify({ title: "Bob/DeepSeek-V4-Uncensored-GGUF", url: "https://x" }, src({ kind: "hf-models", lane: "models" })).keep).toBe(false);
  });

  it("drops off-topic items from filtered feeds", () => {
    expect(classify({ title: "Postgres internals", url: "https://x" }, src({ aiFilter: true })).keep).toBe(false);
  });

  it("recognises major providers on OpenRouter only", () => {
    const or = src({ kind: "openrouter", lane: "models" });
    expect(classify({ title: "Anthropic: Claude Opus 5.5", url: "https://x" }, or).reasons).toEqual(["Model mới"]);
    expect(classify({ title: "SomeCo: Tiny Model", url: "https://x" }, or).reasons).toEqual([]);
  });
});

it("entitiesIn merges spellings of a versioned model", () => {
  expect(entitiesIn("gpt 5.5 vs GPT-5.5 and Kimi K3.1").map((e) => e.key).sort()).toEqual(["gpt 5.5", "kimi k3.1"]);
  expect(entitiesIn("Claude is nice")).toEqual([]);
});

it("topicsOf matches multiple topics", () => {
  expect(topicsOf("Open-source coding agent for local models")).toEqual(expect.arrayContaining(["agents", "coding", "open"]));
});

it("canonicalUrl removes tracking and host variants", () => {
  expect(canonicalUrl("http://www.a.com/x/?utm_source=hn&id=1#top")).toBe("https://a.com/x?id=1");
});

it("decayed halves after one half-life", () => {
  expect(decayed(40, 96 * 3_600_000, "labs")).toBeCloseTo(20);
});

it("orgsOf attributes products to their maker without matching lookalikes", () => {
  expect(orgsOf("Claude Code vs ChatGPT")).toEqual(["openai", "anthropic"]);
  expect(orgsOf("Writing metadata for meta tags")).toEqual([]);
});

describe("sectorsOf", () => {
  const plain = src({});
  it.each([
    ["JPMorgan Chase signs cybersecurity and coding deal with OpenAI", "banking"],
    ["BMO Turns to Agentic AI to Resolve Card Issues", "banking"],
    ["Ngân hàng đối mặt 4 thách thức khi ứng dụng AI", "banking"],
    ["Hospitals adopt AI scribes for patients", "health"],
    ["AI tutors reach students in rural schools", "education"],
  ])("classifies %s", (title, expected) => {
    expect(sectorsOf(title, plain)).toContain(expected);
  });

  it("ignores research and model listings", () => {
    expect(sectorsOf("Multi-Teacher Distillation for Hospitals", src({ lane: "papers" }))).toEqual([]);
  });

  it("requires AI in the headline for general trade press", () => {
    const press = src({ aiFilter: true, aiInTitle: true });
    expect(classify({ title: "Wells Fargo exec sees M&A attitude", summary: "AI came up too", url: "https://x" }, press).keep).toBe(false);
    expect(classify({ title: "Ngân hàng ứng dụng AI", url: "https://x" }, press).keep).toBe(true);
  });

  it("trusts a trade publication's own industry", () => {
    expect(sectorsOf("Some AI rollout", src({ sector: "health" }))).toEqual(["health"]);
  });

  it("does not read unrelated words as banking", () => {
    expect(sectorsOf("Riverbank model runs", plain)).toEqual([]);
    expect(sectorsOf("AI talent and the H-1B visa", plain)).toEqual([]);
  });
});

it("reads banking themes and bank names from titles", () => {
  const title = "JPMorgan Chase signs cybersecurity and coding deal with OpenAI";
  expect(BANK_THEMES.filter((x) => x.re.test(title)).map((x) => x.key)).toEqual(["cyber"]);
  expect(BANKS.filter((x) => x.re.test(title)).map((x) => x.label)).toEqual(["JPMorgan"]);
});

it("recognises Vietnamese AI wording", () => {
  expect(isAiRelated("Ứng dụng trí tuệ nhân tạo tại ngân hàng")).toBe(true);
});

describe("security at Vietnamese financial institutions", () => {
  const verdict = (title: string, summary = "") => classifyVnFinance({ title, url: "https://x", summary });

  it.each([
    ["Shinhan Bank Việt Nam gián đoạn dịch vụ 4 ngày liên tiếp sau khi bị tấn công mạng", ["Tấn công mạng", "Gián đoạn dịch vụ"], true],
    ["Ngân hàng số Timo gián đoạn dịch vụ giữa cao điểm thanh toán cuối năm", ["Gián đoạn dịch vụ"], true],
    ["Ngân hàng Nhà nước yêu cầu hệ thống chủ động ứng phó tấn công mạng", ["Tấn công mạng"], true],
    ["Nhận diện một số xu hướng và rủi ro an ninh mạng trong lĩnh vực ngân hàng năm 2027", ["An toàn thông tin"], false],
    ["Deepfake và giả mạo danh tính thách thức hệ thống bảo mật ngân hàng số", ["Giả mạo, lừa đảo số"], false],
    ["Ứng dụng Ngân hàng số Timo hoạt động trở lại", ["Gián đoạn dịch vụ"], false],
    // A rumour is labelled and never promoted.
    ["Thực hư Ngân hàng Shinhan Việt Nam bị tấn công mạng", ["Chưa xác nhận", "Tấn công mạng"], false],
  ])("tags %s", (title, tags, must) => {
    const v = verdict(title);
    expect(v.tags).toEqual(tags);
    expect(v.reasons.length > 0).toBe(must);
  });

  it.each([
    "Campuchia siết giao dịch liên ngân hàng vì lo tấn công mạng",
    "Ngân hàng Pháp xác nhận bị tấn công mạng, thất thoát khoảng 100 triệu euro",
    "Ngành tài chính Anh báo động đỏ trước làn sóng tấn công mạng bằng AI",
    "Tin tặc nhắm vào ngân hàng máu tại Pháp",
    "Vietcombank tăng lãi suất tiết kiệm kỳ hạn 12 tháng",
    "Bắt giám đốc lừa đảo góp vốn bất động sản, vay ngân hàng 10 tỷ",
    "Apple cảnh báo lỗ hổng bảo mật nghiêm trọng trên iPhone",
  ])("drops %s", (title) => expect(verdict(title).keep).toBe(false));

  it("does not mistake everyday words for countries", () => {
    expect(verdict("Ngân hàng triển khai giải pháp bảo mật mới, khách hàng lưu ý", "Biện pháp phù hợp đạo đức nghề nghiệp").keep).toBe(true);
  });

  it("keeps an incident abroad in the summary out, unless a Vietnamese institution is named", () => {
    expect(verdict("Tin tặc tấn công 2 ngân hàng lớn", "Vụ việc xảy ra tại Hàn Quốc").keep).toBe(false);
    expect(verdict("Tin tặc tấn công ngân hàng", "Sau vụ ở Hàn Quốc, Vietcombank cho biết").keep).toBe(true);
  });

  it("routes international press about Vietnamese banks to the same list", () => {
    const press = src({ id: "sec-x", name: "The Record", lane: "threats" });
    const c = classify({ title: "Vietnam bank hit by cyberattack, customer data stolen", url: "https://x" }, press);
    expect(c.metric).toContain("Tài chính Việt Nam");
    expect(isVnFinanceRow("threats", c.metric)).toBe(true);
    expect(isVnFinanceRow("threats", "Đang bị khai thác")).toBe(false);
  });
});

describe("security news", () => {
  const press = src({ id: "sec-x", name: "SecurityWeek", lane: "threats" });
  const tags = (title: string, summary = "") => classifyThreat({ title, url: "https://x", summary }).tags;

  it.each([
    ["Linux Kernel Flaw Targeted in LLM-Assisted Attacks Added to CISA KEV", ["AI bị dùng để tấn công", "Đang bị khai thác"]],
    ["AI Attacks Hit at Least 17 States' Unemployment Systems", ["AI bị dùng để tấn công"]],
    ["Threat actors use AI-assisted framework to target Linux systems", ["AI bị dùng để tấn công"]],
    ["Linux Bug Enables Sandbox Escape in Claude Cowork", ["Nhắm vào hệ thống AI"]],
    ["531 Websites Try to Trick AI Coding Agents Into Handing Over Git Repositories", ["Nhắm vào hệ thống AI"]],
    ["Critical Fortinet Flaw Allowing Unauthenticated Code Execution Under Active Exploitation", ["Đang bị khai thác", "Nghiêm trọng"]],
    ["South Korea, Singapore, Hong Kong Scramble Following Financial Breaches", ["Rò rỉ / ransomware", "Ngành tài chính"]],
  ])("tags %s", (title, expected) => expect(tags(title)).toEqual(expected));

  it.each([
    "ChatGPT web and Codex are experiencing outages, OpenAI is rolling out a fix",
    "Microsoft named a Leader in the 2026 Gartner Magic Quadrant for SIEM",
    "Xage Security Raises $65 Million to Expand Zero Trust Platform",
    "Want to Rent an Internet Address at the White House?",
  ])("drops %s", (title) => expect(classifyThreat({ title, url: "https://x" }).keep).toBe(false));

  it("trusts an AI mention in the summary only under an attack headline", () => {
    expect(tags("Cyber chief nominee vows to address escalating threats", "Questions about AI-powered attacks")).toEqual([]);
    expect(tags("Fortra Confirms Cobalt Strike Disruption Was a Cyberattack", "an AI-driven intrusion")).toContain("AI bị dùng để tấn công");
  });

  it("keeps AI security in the AI trends and the rest out of them", () => {
    const ai = classify({ title: "Hackers abuse AI coding agents to steal secrets", url: "https://x" }, press);
    expect(ai.topics).toContain("aisec");
    expect(ai.reasons).toEqual(["Tấn công dùng AI"]);
    expect(ai.offTrack).toBe(false);
    const other = classify({ title: "Attackers Exploit Critical Microsoft Exchange Zero-Day Flaw", url: "https://x", summary: "CVE-2026-145693" }, press);
    expect(other).toMatchObject({ keep: true, topics: [], reasons: [], offTrack: true, metric: "Đang bị khai thác · Nghiêm trọng · CVE-2026-145693" });
  });

  it("never makes a weekly round-up a must-see", () => {
    const v = classifyThreat({ title: "Recap: Exchange 0-Day, AI-Powered Attacks, Fake MCP Servers and More", url: "https://x" });
    expect(v.keep).toBe(true);
    expect(v.reasons).toEqual([]);
  });

  it("lists research about AI attackers without making it a must-see", () => {
    const v = classifyThreat({ title: "Researchers Trick Offensive AI Agents Into Playing Video Games", url: "https://x" });
    expect(v.tags).toEqual(["AI bị dùng để tấn công"]);
    expect(v.reasons).toEqual([]);
  });

  it("flags an exploited flaw in an AI product as must-see", () => {
    const kev = src({ id: "sec-kev", lane: "kev", kind: "kev", tier: 1 });
    const metric = (product: string) => `ĐANG BỊ KHAI THÁC · ${product} · CISA yêu cầu vá trước 23/12/2026`;
    const ai = classify({ title: "CVE-2026-144435 · F5 AI Guardrails and Red Team Server-Side Request Forgery Vulnerability", url: "https://x", metric: metric("F5 AI Guardrails and Red Team") }, kev);
    expect(ai).toMatchObject({ topics: ["aisec"], reasons: ["Sản phẩm AI bị khai thác thực tế"] });
    const other = classify({ title: "CVE-2026-0342 · Palo Alto PAN-OS Improper Verification of Cryptographic Signature Vulnerability", url: "https://x", metric: metric("Palo Alto Networks PAN-OS") }, kev);
    expect(other).toMatchObject({ topics: [], reasons: [], offTrack: true });
  });
});
