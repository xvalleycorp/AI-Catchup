// Reads the article behind a story into plain text for the model. No dependencies.
//
// Known hosts get their clean source (GitHub README or release notes, Hugging Face model card, arXiv abstract);
// any other page goes through a small readability pass: drop chrome, keep paragraphs, headings and list items.
// A page that yields too little text (paywall, app shell) counts as unread, and the caller falls back to the feed text.

import { guardedFetch } from "./net-guard.mjs";

const UA = "Mozilla/5.0 (compatible; DXA-CatchupReader/1.0; +https://catchup.xai.io.vn)";
const TIMEOUT_MS = 20_000;
const MAX_BYTES = 2_500_000;
/** Cap on markup handed to the readability regexes (they are quadratic on adversarial input). */
const MAX_HTML_CHARS = 200_000;
/** Below this, the page is most likely a shell or a paywall. */
export const MIN_READABLE = 400;

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", hellip: "…", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", laquo: "«", raquo: "»", copy: "©", reg: "®", trade: "™", middot: "·", bull: "•" };

export function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : "";
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

const stripTags = (s) => decodeEntities(s.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();

function meta(html, name) {
  const re = new RegExp(`<meta[^>]+(?:property|name)=["']${name}["'][^>]*>`, "i");
  const tag = re.exec(html)?.[0];
  const content = tag && /content=["']([^"']*)["']/i.exec(tag)?.[1];
  return content ? stripTags(content) : null;
}

/** Main text of an HTML page. */
export function htmlToText(html) {
  // The tag regexes below are quadratic on hostile markup; an article's text sits well within this prefix.
  if (html.length > MAX_HTML_CHARS) html = html.slice(0, MAX_HTML_CHARS);
  const description = meta(html, "og:description") ?? meta(html, "description");
  let doc = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|svg|template|iframe|form|button|select)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<(nav|header|footer|aside)\b[\s\S]*?<\/\1>/gi, " ");
  const region = (tag) => {
    const parts = [...doc.matchAll(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`, "gi"))].map((m) => m[1]);
    return parts.sort((a, b) => b.length - a.length)[0];
  };
  const article = region("article");
  const main = region("main");
  doc = article && stripTags(article).length > MIN_READABLE ? article : main && stripTags(main).length > MIN_READABLE ? main : doc;

  const blocks = [];
  const seen = new Set();
  for (const m of doc.matchAll(/<(p|h[1-4]|li|blockquote|pre|td)\b[^>]*>([\s\S]*?)<\/\1>/gi)) {
    const text = stripTags(m[2]);
    const heading = m[1][0].toLowerCase() === "h";
    if (text.length < (heading ? 8 : 40) || seen.has(text)) continue;
    seen.add(text);
    blocks.push(heading ? `## ${text}` : text);
  }
  return { text: blocks.join("\n"), description };
}

async function get(url, accept = "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5", extra = {}, retry = true) {
  let res;
  try {
    // guardedFetch refuses loopback, LAN and metadata addresses, on the first URL and on every redirect.
    res = await guardedFetch(url, { headers: { "User-Agent": UA, Accept: accept, "Accept-Language": "en,vi;q=0.8", ...extra }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (e) {
    if (/bị chặn|Không đọc|không hợp lệ|chuyển hướng|thông tin đăng nhập/.test(e?.message ?? "")) throw e; // a refusal is final
    // One retry for a dropped connection; a refusal (HTTP 4xx) is final and handled by the caller.
    if (!retry) throw e;
    await new Promise((r) => setTimeout(r, 2000));
    return get(url, accept, extra, false);
  }
  if (!res.ok) {
    await res.body?.cancel();
    throw new Error(`HTTP ${res.status}`);
  }
  const type = res.headers.get("content-type") ?? "";
  if (/pdf|octet-stream|image\/|video\/|audio\//i.test(type)) {
    await res.body?.cancel();
    throw new Error(`Không đọc loại nội dung ${type.split(";")[0]}`);
  }
  // Read a bounded prefix: some pages are tens of megabytes of inline data.
  const reader = res.body.getReader();
  const chunks = [];
  let size = 0;
  while (size < MAX_BYTES) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.byteLength;
  }
  await reader.cancel().catch(() => {});
  return { text: new TextDecoder().decode(Buffer.concat(chunks)), type };
}

/** Markdown source is already clean text; drop images, badges, HTML and link targets. */
export function markdownToText(md) {
  return md
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/^---\n[\s\S]*?\n---\n/, "") // front matter of model cards
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/<[^>]+>/g, " ")
    .replace(/```[\s\S]*?```/g, (block) => (block.length > 600 ? "[đoạn mã]" : block))
    .replace(/[ \t]+/g, " ")
    .replace(/^ +| +$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Clean source for hosts that have one; null for anything else. */
export function specialSource(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  const parts = u.pathname.split("/").filter(Boolean);
  if (u.hostname === "github.com" && parts.length >= 2) {
    const [owner, repo] = parts;
    if (parts[2] === "releases" && parts[3] === "tag" && parts[4]) {
      return { kind: "gh-release", url: `https://api.github.com/repos/${owner}/${repo}/releases/tags/${parts.slice(4).join("/")}` };
    }
    if (parts.length === 2) return { kind: "gh-readme", url: `https://api.github.com/repos/${owner}/${repo}/readme` };
  }
  if (u.hostname === "huggingface.co") {
    if (parts[0] === "papers" && parts[1]) return { kind: "arxiv", url: `https://export.arxiv.org/api/query?id_list=${encodeURIComponent(parts[1])}` };
    if (parts.length === 2 && !["blog", "spaces", "datasets", "docs", "papers", "collections"].includes(parts[0])) {
      return { kind: "hf-card", url: `https://huggingface.co/${parts[0]}/${parts[1]}/raw/main/README.md` };
    }
  }
  if (u.hostname.endsWith("arxiv.org") && (parts[0] === "abs" || parts[0] === "pdf") && parts[1]) {
    return { kind: "arxiv", url: `https://export.arxiv.org/api/query?id_list=${encodeURIComponent(parts[1].replace(/\.pdf$/, "").replace(/v\d+$/, ""))}` };
  }
  return null;
}

/**
 * Text of the article at `url`, at most `maxChars`.
 * Returns { text, full } — full is false when only a description or nothing could be read.
 */
export async function readArticle(url, maxChars, env = {}) {
  const special = specialSource(url);
  let text = "";
  let description = null;
  if (special) {
    const gh = special.kind.startsWith("gh-") && env.GITHUB_TOKEN ? { Authorization: `Bearer ${env.GITHUB_TOKEN}` } : {};
    if (special.kind === "gh-readme") text = markdownToText((await get(special.url, "application/vnd.github.raw", gh)).text);
    else if (special.kind === "gh-release") {
      const r = JSON.parse((await get(special.url, "application/vnd.github+json", gh)).text);
      text = markdownToText(`${r.name ?? r.tag_name ?? ""}\n\n${r.body ?? ""}`);
    } else if (special.kind === "hf-card") text = markdownToText((await get(special.url, "text/plain")).text);
    else if (special.kind === "arxiv") {
      const xml = (await get(special.url, "application/atom+xml")).text;
      const entry = /<entry>([\s\S]*?)<\/entry>/.exec(xml)?.[1] ?? "";
      const title = stripTags(/<title>([\s\S]*?)<\/title>/.exec(entry)?.[1] ?? "");
      const abstract = stripTags(/<summary>([\s\S]*?)<\/summary>/.exec(entry)?.[1] ?? "");
      text = abstract ? `${title}\n\n${abstract}` : "";
      // An abstract is the whole point of a paper listing, even if it is short.
      if (text) return { text: text.slice(0, maxChars), full: true };
    }
  } else {
    const page = await get(url);
    const out = /html|xml/i.test(page.type) || /^\s*</.test(page.text) ? htmlToText(page.text) : { text: page.text, description: null };
    text = out.text;
    description = out.description;
  }
  if (text.length >= MIN_READABLE) return { text: text.length > maxChars ? `${text.slice(0, maxChars)}\n[…]` : text, full: true };
  return { text: [description, text].filter(Boolean).join("\n").slice(0, maxChars), full: false };
}
