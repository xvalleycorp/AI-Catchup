import type { LifecycleSource, Source } from "./types";

const rss = (id: string, name: string, lane: Source["lane"], tier: Source["tier"], url: string, aiFilter = false): Source => ({
  id, name, lane, tier, kind: "rss", url, aiFilter,
});

const sector = (id: string, name: string, tier: Source["tier"], url: string, key?: string, aiInTitle = true): Source => ({
  id, name, lane: "industry", tier, kind: "rss", url, aiFilter: true, sector: key, aiInTitle,
});

const release = (repo: string, name: string): Source => ({
  id: `rel-${repo.replace(/\W+/g, "-").toLowerCase()}`,
  name, lane: "tools", tier: 2, kind: "gh-release",
  url: `https://github.com/${repo}/releases.atom`,
});

const trending = (id: string, name: string, path: string): Source => ({
  id, name, lane: "github", tier: 2, kind: "gh-trending", live: true, aiFilter: true,
  url: `https://github.com/trending${path}`,
});

/** Security advisories for the AI stack, newest first. One request per ecosystem. */
const advisories = (id: string, name: string, ecosystem: string, packages: string[]): Source => ({
  id, name, lane: "security", tier: 2, kind: "gh-advisory",
  url: `https://api.github.com/advisories?ecosystem=${ecosystem}&affects=${packages.map(encodeURIComponent).join(",")}&sort=published&direction=desc&per_page=30`,
});

/** Security press: kept when about AI or a major incident, see classifyThreat in rules.ts. */
const threats = (id: string, name: string, url: string, maxBytes?: number): Source => ({
  id, name, lane: "threats", tier: 2, kind: "rss", url, ...(maxBytes ? { maxBytes } : {}),
});

/** Vietnamese press: kept only when about security at banks and financial institutions in Vietnam, see classifyVnFinance in rules.ts. */
const vnPress = (id: string, name: string, url: string, maxBytes = 200_000): Source => ({
  id: `vnb-${id}`, name, lane: "vnbank", tier: 2, kind: "rss", url, maxItems: 100, maxBytes,
});

/** Add, remove or tune a source here; nothing else needs to change. */
export const SOURCES: Source[] = [
  // Official lab channels
  rss("openai", "OpenAI", "labs", 1, "https://openai.com/news/rss.xml"),
  { id: "anthropic", name: "Anthropic", lane: "labs", tier: 1, kind: "anthropic", url: "https://www.anthropic.com/news" },
  { id: "anthropic-eng", name: "Anthropic Engineering", lane: "labs", tier: 1, kind: "anthropic", url: "https://www.anthropic.com/engineering" },
  rss("deepmind", "Google DeepMind", "labs", 1, "https://deepmind.google/blog/rss.xml"),
  rss("google-ai", "Google AI", "labs", 1, "https://blog.google/technology/ai/rss/"),
  { id: "meta-ai", name: "Meta AI", lane: "labs", tier: 1, kind: "meta", url: "https://ai.meta.com/blog/" },
  rss("mistral", "Mistral", "labs", 1, "https://mistral.ai/news/rss"),
  rss("hf-blog", "Hugging Face", "labs", 2, "https://huggingface.co/blog/feed.xml"),
  rss("nvidia", "NVIDIA", "labs", 2, "https://blogs.nvidia.com/blog/category/generative-ai/feed/"),
  rss("msr", "Microsoft Research", "labs", 2, "https://www.microsoft.com/en-us/research/feed/", true),

  // GitHub
  trending("gh-trend-all", "GitHub", "?since=daily"),
  trending("gh-trend-py", "GitHub", "/python?since=daily"),
  trending("gh-trend-ts", "GitHub", "/typescript?since=daily"),
  trending("gh-trend-week", "GitHub", "?since=weekly"),
  { id: "gh-new", name: "GitHub", lane: "github", tier: 2, kind: "gh-search", url: "https://api.github.com/search/repositories", live: true },

  // Models
  { id: "hf-models", name: "Hugging Face", lane: "models", tier: 2, kind: "hf-models", live: true, url: "https://huggingface.co/api/models?sort=trendingScore&limit=30" },
  { id: "openrouter", name: "OpenRouter", lane: "models", tier: 2, kind: "openrouter", url: "https://openrouter.ai/api/v1/models", maxBytes: 80_000 },

  // Papers
  { id: "hf-papers", name: "Hugging Face", lane: "papers", tier: 2, kind: "hf-papers", url: "https://huggingface.co/api/daily_papers?limit=40" },

  // Community
  { id: "hn", name: "Hacker News", lane: "community", tier: 2, kind: "hn", aiFilter: true, url: "https://hn.algolia.com/api/v1/search_by_date" },
  // r/LocalLLaMA and r/MachineLearning were removed 2026-12-22: Reddit answers anonymous feed requests with 403/404/429
  // (failing since 2026-11-17). Bringing them back needs a Reddit OAuth app.
  { id: "lobsters", name: "Lobsters", lane: "community", tier: 3, kind: "lobsters", url: "https://lobste.rs/t/ai.json" },

  // Press and analysis
  rss("latent", "Latent Space / AINews", "news", 2, "https://www.latent.space/feed"),
  rss("simonw", "Simon Willison", "news", 2, "https://simonwillison.net/atom/everything/", true),
  rss("interconnects", "Interconnects", "news", 2, "https://www.interconnects.ai/feed"),
  rss("import-ai", "Import AI", "news", 2, "https://importai.substack.com/feed"),
  rss("raschka", "Ahead of AI", "news", 2, "https://magazine.sebastianraschka.com/feed"),
  rss("techcrunch", "TechCrunch AI", "news", 3, "https://techcrunch.com/category/artificial-intelligence/feed/"),
  rss("verge", "The Verge AI", "news", 3, "https://www.theverge.com/rss/ai-artificial-intelligence/index.xml"),
  rss("decoder", "The Decoder", "news", 3, "https://the-decoder.com/feed/"),
  rss("mit-tr", "MIT Tech Review", "news", 3, "https://www.technologyreview.com/topic/artificial-intelligence/feed"),

  // AI in banking and finance, followed more closely than other industries
  sector("finextra", "Finextra", 2, "https://www.finextra.com/rss/channel.aspx?channel=ai", "banking", false),
  sector("banking-dive", "Banking Dive", 2, "https://www.bankingdive.com/feeds/news/", "banking"),
  sector("pymnts", "PYMNTS", 3, "https://www.pymnts.com/category/artificial-intelligence-2/feed/", undefined, false),
  sector("bis-fsi", "BIS", 2, "https://www.bis.org/doclist/bis_fsi_publs.rss", "banking"),
  sector("fsb", "FSB", 2, "https://www.fsb.org/feed/", "banking"),

  // AI in other industries: one trade publication each
  sector("healthcare-dive", "Healthcare Dive", 3, "https://www.healthcaredive.com/feeds/news/", "health"),
  sector("highered-dive", "Higher Ed Dive", 3, "https://www.highereddive.com/feeds/news/", "education"),
  sector("edsurge", "EdSurge", 3, "https://www.edsurge.com/articles_rss", "education"),
  sector("retail-dive", "Retail Dive", 3, "https://www.retaildive.com/feeds/news/", "retail"),
  sector("manufacturing-dive", "Manufacturing Dive", 3, "https://www.manufacturingdive.com/feeds/news/", "manufacturing"),
  sector("utility-dive", "Utility Dive", 3, "https://www.utilitydive.com/feeds/news/", "energy"),
  sector("supplychain-dive", "Supply Chain Dive", 3, "https://www.supplychaindive.com/feeds/news/", "logistics"),
  sector("artificial-lawyer", "Artificial Lawyer", 3, "https://www.artificiallawyer.com/feed/", "legal"),

  // Vulnerabilities in widely used AI libraries
  advisories("sec-pip", "GitHub Advisory", "pip", [
    "langchain", "langchain-core", "langchain-community", "langchain-openai", "langgraph", "llama-index", "llama-index-core",
    "transformers", "huggingface-hub", "sentence-transformers", "vllm", "sglang", "torch", "keras", "onnxruntime", "openai",
    "anthropic", "mcp", "litellm", "gradio", "mlflow", "ray", "crewai", "autogen-agentchat", "haystack-ai", "chromadb",
    "qdrant-client", "ollama",
  ]),
  advisories("sec-npm", "GitHub Advisory", "npm", [
    "@modelcontextprotocol/sdk", "langchain", "@langchain/core", "@langchain/community", "openai", "@anthropic-ai/sdk", "ai",
    "ollama", "llamaindex", "@huggingface/transformers", "chromadb",
  ]),
  advisories("sec-go", "GitHub Advisory", "go", ["github.com/ollama/ollama", "github.com/tmc/langchaingo"]),

  // Security news: attacks that use AI or target AI systems, and major incidents
  threats("sec-thn", "The Hacker News", "https://feeds.feedburner.com/TheHackersNews"),
  threats("sec-securityweek", "SecurityWeek", "https://www.securityweek.com/feed/"),
  threats("sec-darkreading", "Dark Reading", "https://www.darkreading.com/rss.xml"),
  threats("sec-record", "The Record", "https://therecord.media/feed"),
  threats("sec-krebs", "Krebs on Security", "https://krebsonsecurity.com/feed/"),
  threats("sec-msft", "Microsoft Security", "https://www.microsoft.com/en-us/security/blog/feed/", 250_000),
  threats("sec-unit42", "Unit 42", "https://unit42.paloaltonetworks.com/feed/"),
  threats("sec-talos", "Cisco Talos", "https://blog.talosintelligence.com/rss/", 250_000),
  threats("sec-p0", "Project Zero", "https://googleprojectzero.blogspot.com/feeds/posts/default", 250_000),
  threats("sec-owasp-genai", "OWASP GenAI", "https://genai.owasp.org/feed/", 250_000),
  threats("sec-embrace", "Embrace The Red", "https://embracethered.com/blog/index.xml", 250_000),

  // CISA's catalog of exploited vulnerabilities, from CISA's own GitHub mirror (cisa.gov refuses automated clients).
  // Newest first, so a prefix covers the last few weeks.
  { id: "sec-kev", name: "CISA KEV", lane: "kev", tier: 1, kind: "kev", url: "https://raw.githubusercontent.com/cisagov/kev-data/main/known_exploited_vulnerabilities.json", maxBytes: 160_000 },

  // Information security at Vietnamese banks and financial institutions. Publisher feeds only: Google News disallows bots on search.
  vnPress("vnexpress-kd", "VnExpress", "https://vnexpress.net/rss/kinh-doanh.rss"),
  vnPress("vnexpress-cn", "VnExpress", "https://vnexpress.net/rss/khoa-hoc-cong-nghe.rss"),
  vnPress("vnexpress-pl", "VnExpress", "https://vnexpress.net/rss/phap-luat.rss"),
  vnPress("cafef-nh", "CafeF", "https://cafef.vn/tai-chinh-ngan-hang.rss"),
  vnPress("cafef-kts", "CafeF", "https://cafef.vn/kinh-te-so.rss"),
  vnPress("cafef-dn", "CafeF", "https://cafef.vn/doanh-nghiep.rss"),
  vnPress("dantri-kd", "Dân trí", "https://dantri.com.vn/rss/kinh-doanh.rss"),
  vnPress("dantri-cn", "Dân trí", "https://dantri.com.vn/rss/cong-nghe.rss"),
  vnPress("vietnamnet-tc", "VietNamNet", "https://vietnamnet.vn/kinh-doanh/tai-chinh.rss"),
  vnPress("vietnamnet-cn", "VietNamNet", "https://vietnamnet.vn/cong-nghe.rss"),
  vnPress("thanhnien-nh", "Thanh Niên", "https://thanhnien.vn/rss/kinh-te/ngan-hang.rss"),
  vnPress("thanhnien-cn", "Thanh Niên", "https://thanhnien.vn/rss/cong-nghe.rss"),
  vnPress("tuoitre-kd", "Tuổi Trẻ", "https://tuoitre.vn/rss/kinh-doanh.rss"),
  vnPress("tuoitre-cn", "Tuổi Trẻ", "https://tuoitre.vn/rss/nhip-song-so.rss"),
  vnPress("vneconomy-kts", "VnEconomy", "https://vneconomy.vn/kinh-te-so.rss"),
  vnPress("vneconomy-tc", "VnEconomy", "https://vneconomy.vn/tai-chinh.rss"),
  vnPress("vietnambiz", "VietnamBiz", "https://vietnambiz.vn/tai-chinh/ngan-hang.rss"),
  vnPress("vietnamfinance", "VietnamFinance", "https://vietnamfinance.vn/ngan-hang.rss"),
  vnPress("vietnamplus", "VietnamPlus", "https://www.vietnamplus.vn/rss/kinhte/taichinh.rss"),
  vnPress("tbnh", "Thời báo Ngân hàng", "https://thoibaonganhang.vn/rss_feed/"),
  vnPress("tinnhanhck", "Tin nhanh Chứng khoán", "https://www.tinnhanhchungkhoan.vn/rss/ngan-hang-7.rss"),
  vnPress("genk", "GenK", "https://genk.vn/rss/home.rss"),

  // Tool releases to watch
  release("anthropics/claude-code", "Claude Code"),
  release("openai/codex", "Codex CLI"),
  release("google-gemini/gemini-cli", "Gemini CLI"),
  release("ollama/ollama", "Ollama"),
  release("ggml-org/llama.cpp", "llama.cpp"),
  release("vllm-project/vllm", "vLLM"),
  release("huggingface/transformers", "Transformers"),
  release("langchain-ai/langgraph", "LangGraph"),
];

export const SOURCE_BY_ID = new Map(SOURCES.map((s) => [s.id, s]));

/** Official model deprecation pages. Only definite shutdown dates are kept. */
export const LIFECYCLE_SOURCES: LifecycleSource[] = [
  { id: "life-openai", provider: "OpenAI", url: "https://developers.openai.com/api/docs/deprecations.md", page: "https://developers.openai.com/api/docs/deprecations" },
  { id: "life-anthropic", provider: "Anthropic", url: "https://platform.claude.com/docs/en/about-claude/model-deprecations.md", page: "https://platform.claude.com/docs/en/about-claude/model-deprecations" },
  { id: "life-gemini", provider: "Google Gemini", url: "https://ai.google.dev/gemini-api/docs/deprecations.md.txt", page: "https://ai.google.dev/gemini-api/docs/deprecations" },
];
