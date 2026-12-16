#!/usr/bin/env node
// AI Catchup reader: runs on LLM Labs (Mac Studio M5) next to LM Studio.
//
// One run: check in → take the most important unread stories → read each article → ask the local model (Qwen4 35B,
// resident on the M5) for a
// Vietnamese reading → post results → write the session brief when it is due → ask the site to rebuild the page.
// The site never waits for the model; when this machine is off the page simply shows what it already has.
//
// The M5 is shared with other work, so the agent:
//   • only runs when the configured model is ALREADY loaded in LM Studio (it never loads or unloads a model);
//   • sends one request at a time, with a pause between stories;
//   • stops after MAX_ITEMS_PER_RUN stories or MAX_RUN_MINUTES, whichever comes first.
//
// Usage: node catchup-agent.mjs [--dry-run] [--limit N] [--no-brief]
//   --dry-run  read and analyse, print results, post nothing (to review quality before going live)

import { createHash } from "node:crypto";
import { openSync, closeSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readArticle } from "./extract.mjs";
import { ANALYSIS_SCHEMA, BRIEF_SCHEMA, PROMPT_VERSION, analysisMessages, briefMessages } from "./prompts.mjs";

const VERSION = "1.0.0";
const HERE = dirname(fileURLToPath(import.meta.url));

// ── Configuration: agent.env next to this file, then the environment ────────

/** A value as pasted by hand: no surrounding spaces, quotes or CR, and no repeated "KEY=" in front. */
export function envValue(key, raw) {
  let v = raw.trim().replace(/^["'“”‘’]+|["'“”‘’]+$/g, "").trim();
  while (v.startsWith(`${key}=`)) v = v.slice(key.length + 1).trim();
  return v;
}

function loadEnvFile(path) {
  try {
    for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
      const m = /^\s*(?:export\s+)?([A-Z0-9_]+)\s*=(.*)$/.exec(line);
      if (m && process.env[m[1]] === undefined) process.env[m[1]] = envValue(m[1], m[2]);
    }
  } catch {
    /* optional */
  }
}
loadEnvFile(join(HERE, "agent.env"));

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const option = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };

const cfg = {
  site: (process.env.CATCHUP_URL || "https://catchup.xai.io.vn").replace(/\/$/, ""),
  token: envValue("AGENT_TOKEN", process.env.AGENT_TOKEN || ""),
  llm: (process.env.LLM_BASE_URL || "http://127.0.0.1:1235/v1").replace(/\/$/, ""),
  llmKey: process.env.LLM_API_KEY || "",
  model: process.env.LLM_MODEL || "qwen4-35b",
  requireLoaded: process.env.REQUIRE_LOADED !== "false",
  noThink: process.env.LLM_NO_THINK !== "false",
  maxItems: Number(option("--limit") || process.env.MAX_ITEMS_PER_RUN || 30),
  maxMinutes: Number(process.env.MAX_RUN_MINUTES || 20),
  articleChars: Number(process.env.ARTICLE_CHARS || 7000),
  pauseMs: Number(process.env.PAUSE_MS || 1500),
  timeoutMs: Number(process.env.LLM_TIMEOUT_MS || 180_000),
  dryRun: flag("--dry-run"),
  brief: !flag("--no-brief"),
  githubToken: process.env.GITHUB_TOKEN || "",
};

const log = (event, data = {}) => console.log(JSON.stringify({ t: new Date().toISOString(), event, ...data }));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── Site API ────────────────────────────────────────────────────────────────

async function site(method, path, body) {
  const res = await fetch(`${cfg.site}${path}`, {
    method,
    headers: { Authorization: `Bearer ${cfg.token}`, "Content-Type": "application/json", "User-Agent": `dxa-catchup-agent/${VERSION}` },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(30_000),
  });
  const text = await res.text();
  if (res.status === 401) {
    // Compare with the fingerprint of the Worker's token without ever printing either.
    const print = createHash("sha256").update(cfg.token).digest("hex").slice(0, 12);
    throw new Error(`${method} ${path}: HTTP 401, token bị từ chối. Token đang dùng: ${cfg.token.length} ký tự, vân tay ${print}. Kiểm tra dòng AGENT_TOKEN trong ${join(HERE, "agent.env")} (hoặc biến môi trường AGENT_TOKEN, vốn được ưu tiên hơn file).`);
  }
  if (!res.ok) throw new Error(`${method} ${path}: HTTP ${res.status} ${text.slice(0, 200)}`);
  return text ? JSON.parse(text) : {};
}

const heartbeat = (note, model) => (cfg.dryRun ? Promise.resolve() : site("POST", "/api/agent/heartbeat", { version: VERSION, model, note }).catch((e) => log("heartbeat_failed", { error: e.message })));

// ── LM Studio ───────────────────────────────────────────────────────────────

const llmHeaders = () => ({ "Content-Type": "application/json", ...(cfg.llmKey ? { Authorization: `Bearer ${cfg.llmKey}` } : {}) });
const matches = (id) => id.toLowerCase() === cfg.model.toLowerCase() || id.toLowerCase().includes(cfg.model.toLowerCase());

/**
 * The model's id if it is loaded now. LM Studio's REST API (/api/v0/models) reports state per model; the
 * OpenAI-compatible /v1/models does not, so without the REST API we cannot tell and, by default, do not run.
 */
async function loadedModel() {
  const root = cfg.llm.replace(/\/v1$/, "");
  try {
    const res = await fetch(`${root}/api/v0/models`, { headers: llmHeaders(), signal: AbortSignal.timeout(10_000) });
    if (res.ok) {
      const { data = [] } = await res.json();
      const hit = data.find((m) => m.type !== "embeddings" && matches(m.id ?? "") && m.state === "loaded");
      return hit ? { id: hit.id, why: null } : { id: null, why: "model_not_loaded" };
    }
  } catch (e) {
    return { id: null, why: `llm_unreachable: ${e.message}` };
  }
  if (cfg.requireLoaded) return { id: null, why: "cannot_check_loaded (đặt REQUIRE_LOADED=false nếu runtime không phải LM Studio)" };
  return { id: cfg.model, why: null };
}

/** Text the model may wrap around its JSON: reasoning, code fences, prose. */
export function parseJsonReply(content) {
  const s = String(content ?? "").replace(/<think>[\s\S]*?<\/think>/g, "").replace(/```(?:json)?/g, "").trim();
  const start = s.indexOf("{");
  const end = s.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("Model không trả JSON");
  return JSON.parse(s.slice(start, end + 1));
}

let structuredOutput = true;

async function complete(model, messages, schema, name, maxTokens) {
  const msgs = cfg.noThink ? messages.map((m, i) => (i === messages.length - 1 ? { ...m, content: `${m.content}\n\n/no_think` } : m)) : messages;
  const body = { model, messages: msgs, temperature: 0.2, max_tokens: maxTokens, stream: false };
  if (structuredOutput) body.response_format = { type: "json_schema", json_schema: { name, strict: true, schema } };
  const res = await fetch(`${cfg.llm}/chat/completions`, { method: "POST", headers: llmHeaders(), body: JSON.stringify(body), signal: AbortSignal.timeout(cfg.timeoutMs) });
  if (res.status === 400 && structuredOutput) {
    // Runtime without JSON-schema output: fall back to plain completion and parse the JSON from the text.
    structuredOutput = false;
    log("structured_output_off", { detail: (await res.text()).slice(0, 200) });
    return complete(model, messages, schema, name, maxTokens);
  }
  if (!res.ok) throw new Error(`LLM HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
  const data = await res.json();
  return { value: parseJsonReply(data.choices?.[0]?.message?.content), tokens: data.usage?.total_tokens ?? 0 };
}

// ── One run ─────────────────────────────────────────────────────────────────

async function analyse(model, job) {
  let article = { text: "", full: false };
  let readError = null;
  try {
    article = await readArticle(job.url, cfg.articleChars, { GITHUB_TOKEN: cfg.githubToken });
  } catch (e) {
    readError = e.message;
  }
  if (!article.text && !job.feedText && !job.title) throw new Error(readError || "Không có nội dung");
  const started = Date.now();
  const { value, tokens } = await complete(model, analysisMessages(job, article), ANALYSIS_SCHEMA, "story_reading", 1200);
  log("analysed", { key: job.key, source: job.source, full: article.full, readError, impact: value.impact, ms: Date.now() - started, tokens });
  return { key: job.key, ok: true, ...value, readFull: article.full };
}

async function writeBrief(model) {
  const { stories = [] } = await site("GET", "/api/agent/brief-input");
  if (stories.length < 3) return log("brief_skipped", { reason: "too_few_stories", n: stories.length });
  const { value } = await complete(model, briefMessages(stories), BRIEF_SCHEMA, "session_brief", 2000);
  const known = new Set(stories.map((s) => s.key));
  value.items = (value.items ?? []).map((it) => ({ ...it, refs: (it.refs ?? []).filter((k) => known.has(k)) }));
  if (cfg.dryRun) return log("brief_dry_run", { brief: value });
  const r = await site("POST", "/api/agent/brief", { model, brief: value });
  log("brief_posted", { id: r.id, items: value.items.length });
}

async function run() {
  if (!cfg.token) throw new Error("Thiếu AGENT_TOKEN (agent/agent.env).");
  const deadline = Date.now() + cfg.maxMinutes * 60_000;

  const { id: model, why } = await loadedModel();
  if (!model) {
    log("skipped", { reason: why });
    await heartbeat(why, null);
    return;
  }

  const queue = await site("GET", `/api/agent/jobs?limit=${cfg.maxItems}&v=${PROMPT_VERSION}`);
  log("run_started", { model, jobs: queue.jobs.length, briefDue: queue.briefDue, session: queue.scan?.session, dryRun: cfg.dryRun });
  await heartbeat(`run: ${queue.jobs.length} tin chờ`, model);

  const pending = [];
  let done = 0;
  let failed = 0;
  const flush = async () => {
    if (!pending.length) return;
    const batch = pending.splice(0);
    if (cfg.dryRun) {
      for (const r of batch) console.log(JSON.stringify(r, null, 2));
      return;
    }
    const r = await site("POST", "/api/agent/results", { model, promptVersion: PROMPT_VERSION, results: batch });
    log("results_posted", r);
  };

  for (const job of queue.jobs) {
    if (Date.now() > deadline) { log("time_budget_reached"); break; }
    try {
      pending.push(await analyse(model, job));
      done++;
    } catch (e) {
      failed++;
      log("analysis_failed", { key: job.key, url: job.url, error: e.message });
      // The lab went away mid-run: stop instead of failing every remaining story, and count nothing against them.
      if (/ECONNREFUSED|fetch failed|LLM HTTP 5\d\d|abort|timeout/i.test(e.message) && !(await loadedModel()).id) { log("lab_gone"); break; }
      pending.push({ key: job.key, ok: false, error: e.message });
    }
    if (pending.length >= 5) await flush();
    await sleep(cfg.pauseMs);
  }
  await flush();

  // The brief waits until every must-see story of the session has been read.
  const must = (j) => Boolean(j?.mustReasons?.length);
  const leftMust = queue.jobs.slice(done + failed).some(must) || (queue.jobs.length >= cfg.maxItems && must(queue.jobs.at(-1)));
  let briefed = false;
  if (cfg.brief && queue.briefDue && !leftMust && Date.now() < deadline) {
    try {
      await writeBrief(model);
      briefed = true;
    } catch (e) {
      log("brief_failed", { error: e.message });
    }
  }

  if (!cfg.dryRun && (done > 0 || briefed)) {
    const r = await site("POST", "/api/agent/publish").catch((e) => ({ error: e.message }));
    log("publish", r);
  }
  await heartbeat(`ok: ${done} tin, ${failed} lỗi${briefed ? ", đã viết bản tin" : ""}`, model);
  log("run_finished", { done, failed, briefed });
}

// launchd may start a run while the previous one is still going: one at a time.
const LOCK = join(HERE, ".run.lock");
function lock() {
  try {
    const age = Date.now() - statSync(LOCK).mtimeMs;
    if (age < (cfg.maxMinutes + 10) * 60_000) return false;
    rmSync(LOCK); // stale lock from a crashed run
  } catch {
    /* no lock */
  }
  try {
    closeSync(openSync(LOCK, "wx"));
    writeFileSync(LOCK, String(process.pid));
    return true;
  } catch {
    return false;
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  if (!lock()) {
    log("skipped", { reason: "previous_run_active" });
  } else {
    run()
      .catch((e) => {
        log("run_failed", { error: e.message });
        process.exitCode = 1;
      })
      .finally(() => rmSync(LOCK, { force: true }));
  }
}
