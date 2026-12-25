#!/usr/bin/env node
// AI Catchup reader: runs on LLM Labs (Mac Studio M5) next to LM Studio.
//
// One run: check in → take the most important unread stories → read each article → ask the local model (Qwen4 35B,
// resident on the M5) for a
// Vietnamese reading → post results → write the session brief when it is due → ask the site to rebuild the page.
// The site never waits for the model; when this machine is off the page simply shows what it already has.
//
// The M5 is shared with other work, so the agent:
//   • wakes the model only when there is something to read: LM Studio loads it on the first request and unloads it
//     by its own idle timer (REQUIRE_LOADED=true: only run when the model is already loaded);
//   • sends one request at a time, with a pause between stories;
//   • stops after MAX_ITEMS_PER_RUN stories or MAX_RUN_MINUTES, whichever comes first.
//
// Usage: node catchup-agent.mjs [--dry-run] [--limit N] [--no-brief] [--backfill [--minutes N]]
//   --dry-run   read and analyse, print results, post nothing (to review quality before going live)
//   --backfill  read every unread story of the last 14 days (the whole page), most important first, in batches;
//               runs until done or --minutes N; safe to stop and start again

import { createHash } from "node:crypto";
import { openSync, closeSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readArticle } from "./extract.mjs";
import { ANALYSIS_SCHEMA, BRIEF_SCHEMA, PROMPT_VERSION, analysisMessages, briefMessages } from "./prompts.mjs";

const VERSION = "1.1.0";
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
  requireLoaded: process.env.REQUIRE_LOADED === "true",
  noThink: process.env.LLM_NO_THINK !== "false",
  maxItems: Number(option("--limit") || process.env.MAX_ITEMS_PER_RUN || 30),
  maxMinutes: Number(process.env.MAX_RUN_MINUTES || 20),
  articleChars: Number(process.env.ARTICLE_CHARS || 7000),
  pauseMs: Number(process.env.PAUSE_MS || 1500),
  timeoutMs: Number(process.env.LLM_TIMEOUT_MS || 180_000),
  /** The first request also waits for LM Studio to load the model from disk. */
  loadTimeoutMs: Number(process.env.LLM_LOAD_TIMEOUT_MS || 600_000),
  dryRun: flag("--dry-run"),
  backfill: flag("--backfill"),
  /** 0 = until everything in the last 14 days is read. */
  backfillMinutes: Number(option("--minutes") || process.env.BACKFILL_MINUTES || 0),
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

/** The entry LLM_MODEL refers to: a loaded one first, then the exact id, then the first partial match. */
export function pickModel(models, wanted) {
  const w = wanted.toLowerCase();
  const hits = models.filter((m) => m.type !== "embeddings" && (m.id ?? "").toLowerCase().includes(w));
  const exact = hits.find((m) => m.id.toLowerCase() === w);
  return exact ?? hits.find((m) => m.state === "loaded") ?? hits[0] ?? null;
}

/**
 * The model to use and whether it is loaded now. LM Studio's REST API (/api/v0/models) reports state per model;
 * the OpenAI-compatible /v1/models does not.
 */
async function findModel() {
  const root = cfg.llm.replace(/\/v1$/, "");
  try {
    const res = await fetch(`${root}/api/v0/models`, { headers: llmHeaders(), signal: AbortSignal.timeout(10_000) });
    if (res.ok) {
      const { data = [] } = await res.json();
      const hit = pickModel(data, cfg.model);
      if (!hit) return { id: null, loaded: false, why: `model_not_found: ${cfg.model}` };
      const loaded = hit.state === "loaded";
      if (!loaded && cfg.requireLoaded) return { id: null, loaded, why: "model_not_loaded" };
      return { id: hit.id, loaded, why: null };
    }
  } catch (e) {
    return { id: null, loaded: false, why: `llm_unreachable: ${e.message}` };
  }
  if (cfg.requireLoaded) return { id: null, loaded: false, why: "cannot_check_loaded (bỏ REQUIRE_LOADED=true nếu runtime không phải LM Studio)" };
  return { id: cfg.model, loaded: true, why: null };
}

/** One tiny request: LM Studio loads the model on demand, which can take minutes for a large one. */
async function wakeModel(model) {
  const started = Date.now();
  const res = await fetch(`${cfg.llm}/chat/completions`, {
    method: "POST", headers: llmHeaders(), signal: AbortSignal.timeout(cfg.loadTimeoutMs),
    body: JSON.stringify({ model, messages: [{ role: "user", content: "ok /no_think" }], max_tokens: 1, stream: false }),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
  await res.text();
  log("model_loaded", { model, ms: Date.now() - started });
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
  const choice = data.choices?.[0];
  // A reply cut at max_tokens is broken JSON; say so instead of reporting a parse error.
  if (choice?.finish_reason === "length") throw new Error(`Model bị cắt ở ${maxTokens} token`);
  return { value: parseJsonReply(choice?.message?.content), tokens: data.usage?.total_tokens ?? 0 };
}

/** One retry: a long reply occasionally comes back cut or malformed; the second try usually parses. */
async function completeWithRetry(model, messages, schema, name, maxTokens) {
  try {
    return await complete(model, messages, schema, name, maxTokens);
  } catch (e) {
    if (/^LLM HTTP/.test(e.message)) throw e;
    log("llm_retry", { name, error: e.message });
    return complete(model, messages, schema, name, maxTokens);
  }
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
  const { value, tokens } = await complete(model, analysisMessages(job, article), ANALYSIS_SCHEMA, "story_reading", 2000);
  log("analysed", { key: job.key, source: job.source, full: article.full, readError, impact: value.impact, ms: Date.now() - started, tokens });
  return { key: job.key, ok: true, ...value, readFull: article.full };
}

async function writeBrief(model) {
  const { stories = [] } = await site("GET", "/api/agent/brief-input");
  if (stories.length < 3) return log("brief_skipped", { reason: "too_few_stories", n: stories.length });
  const { value } = await completeWithRetry(model, briefMessages(stories), BRIEF_SCHEMA, "session_brief", 6000);
  const known = new Set(stories.map((s) => s.key));
  value.items = (value.items ?? []).map((it) => ({ ...it, refs: (it.refs ?? []).filter((k) => known.has(k)) }));
  if (cfg.dryRun) return log("brief_dry_run", { brief: value });
  const r = await site("POST", "/api/agent/brief", { model, brief: value });
  log("brief_posted", { id: r.id, items: value.items.length });
}

async function publish(final = true) {
  let r = await site("POST", "/api/agent/publish").catch((e) => ({ error: e.message }));
  // The site rebuilds at most once a minute; the last publish of a run must not be lost to that.
  if (r.skipped === "recent" && final) {
    await sleep(61_000);
    r = await site("POST", "/api/agent/publish").catch((e) => ({ error: e.message }));
  }
  log("publish", r);
}

async function run() {
  if (!cfg.token) throw new Error("Thiếu AGENT_TOKEN (agent/agent.env).");
  const minutes = cfg.backfill ? cfg.backfillMinutes : cfg.maxMinutes;
  let deadline = minutes > 0 ? Date.now() + minutes * 60_000 : Infinity;
  const days = cfg.backfill ? 14 : 3;

  const { id: model, loaded, why } = await findModel();
  if (!model) {
    log("skipped", { reason: why });
    await heartbeat(why, null);
    return;
  }

  const pending = [];
  let done = 0;
  let failed = 0;
  let published = 0;
  let briefed = false;
  let briefError = null;
  let stop = false;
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
  const must = (j) => Boolean(j?.mustReasons?.length);

  // A scheduled run takes one batch. A backfill keeps taking batches (most important first) until nothing is left,
  // publishing after each so the page fills in as it goes. Stopping it (Ctrl-C) loses at most five readings.
  let budget = cfg.backfill ? Infinity : cfg.maxItems;
  for (let round = 0; budget > 0 && !stop; round++) {
    const limit = Math.min(50, budget);
    const queue = await site("GET", `/api/agent/jobs?limit=${limit}&v=${PROMPT_VERSION}&days=${days}`);
    if (round === 0) {
      if (!loaded) {
        // Nothing to read or write: leave the model asleep.
        if (!queue.jobs.length && !(cfg.brief && queue.briefDue)) {
          log("skipped", { reason: "nothing_to_do" });
          await heartbeat("ok: không có việc", model);
          return;
        }
        const started = Date.now();
        try {
          await wakeModel(model);
        } catch (e) {
          log("skipped", { reason: "model_load_failed", error: e.message });
          await heartbeat(`model_load_failed: ${e.message}`, null);
          return;
        }
        deadline += Date.now() - started; // loading does not eat into the reading time
      }
      log("run_started", { model, jobs: queue.jobs.length, days, backfill: cfg.backfill, briefDue: queue.briefDue, session: queue.scan?.session, dryRun: cfg.dryRun });
      await heartbeat(`${cfg.backfill ? "backfill" : "run"}: ${queue.jobs.length} tin chờ`, model);
    }
    // Nothing new to read is exactly when the brief should be written: no early exit before it.

    let handled = 0;
    for (const job of queue.jobs) {
      if (Date.now() > deadline) { log("time_budget_reached"); stop = true; break; }
      touchLock();
      try {
        pending.push(await analyse(model, job));
        done++;
      } catch (e) {
        failed++;
        log("analysis_failed", { key: job.key, url: job.url, error: e.message });
        // The lab went away mid-run: stop instead of failing every remaining story, and count nothing against them.
        if (/ECONNREFUSED|fetch failed|LLM HTTP 5\d\d|abort|timeout/i.test(e.message) && !(await findModel()).loaded) { log("lab_gone"); stop = true; break; }
        pending.push({ key: job.key, ok: false, error: e.message });
      }
      handled++;
      budget--;
      if (pending.length >= 5) await flush();
      await sleep(cfg.pauseMs);
    }
    await flush();

    // The brief waits until every must-see story has been read; jobs come must-see first.
    const leftMust = queue.jobs.slice(handled).some(must) || (queue.jobs.length >= limit && must(queue.jobs.at(-1)));
    if (cfg.brief && queue.briefDue && !briefed && !leftMust && Date.now() < deadline) {
      try {
        await writeBrief(model);
        briefed = true;
      } catch (e) {
        briefError = e.message;
        log("brief_failed", { error: e.message });
      }
    }
    if (!queue.jobs.length) break;
    if (cfg.dryRun) break; // nothing was posted, so the next batch would be the same stories
    if (cfg.backfill && (done > published || briefed)) {
      log("backfill_progress", { done, failed });
      await publish(false);
      published = done;
    }
  }

  if (!cfg.dryRun && (done > published || (briefed && !cfg.backfill))) await publish();
  // The heartbeat is what the site sees of this machine: a failed brief must show there, not only in the local log.
  await heartbeat(`ok: ${done} tin, ${failed} lỗi${briefed ? ", đã viết bản tin" : ""}${briefError ? `; bản tin lỗi: ${briefError}` : ""}`, model);
  log("run_finished", { done, failed, briefed });
}

// launchd may start a run while the previous one is still going: one at a time.
const LOCK = join(HERE, ".run.lock");
function touchLock() {
  try {
    const t = new Date();
    utimesSync(LOCK, t, t);
  } catch {
    /* lock removed under us: carry on */
  }
}
/** The process holding the lock, if it is still alive. */
function holder() {
  let pid;
  try {
    pid = Number(readFileSync(LOCK, "utf8").trim());
  } catch {
    return null; // no lock
  }
  if (!Number.isInteger(pid) || pid <= 0) return { pid: null, alive: Date.now() - statSync(LOCK).mtimeMs < (cfg.maxMinutes + 10) * 60_000 };
  try {
    process.kill(pid, 0); // signal 0: only asks whether the process exists
    return { pid, alive: true };
  } catch (e) {
    return { pid, alive: e.code === "EPERM" };
  }
}

function lock() {
  const h = holder();
  if (h?.alive) {
    log("skipped", { reason: "previous_run_active", pid: h.pid, since: new Date(statSync(LOCK).birthtimeMs).toISOString() });
    return false;
  }
  if (h) {
    log("stale_lock_removed", { pid: h.pid }); // left by a run that was killed or crashed
    rmSync(LOCK, { force: true });
  }
  try {
    const fd = openSync(LOCK, "wx");
    writeFileSync(fd, String(process.pid));
    closeSync(fd);
    return true;
  } catch {
    log("skipped", { reason: "previous_run_active" });
    return false;
  }
}

function unlock() {
  try {
    if (readFileSync(LOCK, "utf8").trim() === String(process.pid)) rmSync(LOCK, { force: true });
  } catch {
    /* already gone */
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  if (lock()) {
    // Ctrl-C or launchd stopping the job must not leave the lock behind.
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
      process.on(signal, () => {
        log("stopped", { signal });
        unlock();
        process.exit(130);
      });
    }
    run()
      .catch((e) => {
        log("run_failed", { error: e.message });
        process.exitCode = 1;
      })
      .finally(unlock);
  }
}
