// API for the local agent on LLM Labs (Mac Studio M5).
//
// The agent pulls work and pushes results: the Worker never calls or waits for a model, so the page keeps
// running on Workers Free and stays complete when the lab is off. Every route needs the AGENT_TOKEN secret.
//
//   GET  /api/agent/jobs?limit=&v=&days=   stories still to read, most important first; says when a brief is due
//   POST /api/agent/results          analyses (or failures) for those stories
//   GET  /api/agent/brief-input      analysed stories of the last day, for the session brief
//   POST /api/agent/brief            the session brief
//   POST /api/agent/publish          rebuild the page from what was posted (runs as a Workflow, not here)
//   POST /api/agent/heartbeat        agent version, model and note, for operations
//   POST /api/agent/telegram-test    one test message to the configured Telegram channel

import { SOURCE_BY_ID } from "./sources";
import { testTelegram } from "./telegram";
import type { AiBriefInput } from "./types";

const DAY = 86_400_000;
/** Scheduled runs read the last 3 days; a backfill may ask for up to the 14 days the page shows. */
export const JOB_WINDOW = 3 * DAY;
const MAX_JOB_DAYS = 14;
const MAX_JOBS = 50;
const MAX_RESULTS = 50;
const MAX_ATTEMPTS = 3;
const RETRY_AFTER = 2 * 3_600_000;
const PUBLISH_GAP = 60_000;
const MAX_BODY = 256_000;

export const KINDS = ["launch", "research", "funding", "policy", "security", "adoption", "opinion", "other"] as const;

class HttpError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } });

async function digest(s: string): Promise<ArrayBuffer> {
  return crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
}

async function authorize(request: Request, env: Env): Promise<void> {
  const expected = (env as { AGENT_TOKEN?: string }).AGENT_TOKEN;
  if (!expected) throw new HttpError(503, "agent_disabled", "AGENT_TOKEN chưa được đặt.");
  const given = request.headers.get("Authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  // Compare digests: equal length, constant time.
  const [a, b] = await Promise.all([digest(given), digest(expected)]);
  if (!given || !crypto.subtle.timingSafeEqual(a, b)) throw new HttpError(401, "unauthorized", "Sai hoặc thiếu token của agent.");
}

async function readBody<T>(request: Request): Promise<T> {
  const text = await request.text();
  if (text.length > MAX_BODY) throw new HttpError(413, "too_large", "Nội dung quá lớn.");
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new HttpError(400, "bad_json", "Nội dung không phải JSON hợp lệ.");
  }
}

// ── Cleaning what the model wrote ───────────────────────────────────────────

/** Model output is untrusted text: plain strings only, bounded, no control characters. */
export function clean(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const s = value.replace(/<think>[\s\S]*?<\/think>/g, "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").replace(/\s+/g, " ").trim();
  if (!s) return null;
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
}

export function cleanList(value: unknown, maxItems: number, maxLen: number): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const v of value) {
    const s = clean(v, maxLen);
    if (s && !out.includes(s)) out.push(s);
    if (out.length >= maxItems) break;
  }
  return out;
}

export interface CleanResult {
  key: string;
  status: "ok" | "failed";
  titleVi: string | null;
  summary: string | null;
  points: string;
  why: string | null;
  impact: number | null;
  kind: string | null;
  entities: string;
  readFull: 0 | 1;
  error: string | null;
}

export function cleanResult(raw: Record<string, unknown>): CleanResult | null {
  const key = typeof raw.key === "string" && /^[a-z0-9]{4,64}$/i.test(raw.key) ? raw.key : null;
  if (!key) return null;
  const summary = raw.ok === false ? null : clean(raw.summary, 1200);
  if (!summary) {
    return { key, status: "failed", titleVi: null, summary: null, points: "[]", why: null, impact: null, kind: null, entities: "[]", readFull: 0, error: clean(raw.error, 200) ?? "Không có tóm tắt" };
  }
  const impact = Number(raw.impact);
  const kind = typeof raw.kind === "string" && (KINDS as readonly string[]).includes(raw.kind) ? raw.kind : "other";
  return {
    key,
    status: "ok",
    titleVi: clean(raw.titleVi, 200),
    summary,
    points: JSON.stringify(cleanList(raw.points, 5, 300)),
    why: clean(raw.why, 600),
    impact: Number.isInteger(impact) && impact >= 1 && impact <= 5 ? impact : null,
    kind,
    entities: JSON.stringify(cleanList(raw.entities, 12, 60)),
    readFull: raw.readFull === true ? 1 : 0,
    error: null,
  };
}

export function cleanBrief(raw: Record<string, unknown>): AiBriefInput | null {
  const title = clean(raw.title, 200);
  const lede = clean(raw.lede, 800);
  const items = Array.isArray(raw.items)
    ? raw.items.flatMap((it) => {
        const o = (it ?? {}) as Record<string, unknown>;
        const text = clean(o.text, 500);
        return text ? [{ text, refs: cleanList(o.refs, 4, 64).filter((r) => /^[a-z0-9]{4,64}$/i.test(r)) }] : [];
      }).slice(0, 8)
    : [];
  if (!title || !lede || items.length === 0) return null;
  return { title, lede, items, watch: cleanList(raw.watch, 5, 300), actions: cleanList(raw.actions, 5, 300) };
}

/** Session a scan belongs to, in Vietnam time: 2026-12-16-08. */
export function sessionId(scanAt: number): string {
  const vn = new Date(scanAt + 7 * 3_600_000);
  return `${vn.toISOString().slice(0, 10)}-${String(vn.getUTCHours()).padStart(2, "0")}`;
}

// ── Routes ──────────────────────────────────────────────────────────────────

const JOBS_SQL = `
SELECT i.url_key AS key, i.source, i.title, i.url, i.summary, i.metric, i.published_at AS publishedAt, i.reasons, i.topics,
       MAX(i.base_score + CASE WHEN i.reasons != '[]' THEN 1000 ELSE 0 END) AS priority
FROM items i LEFT JOIN item_ai a ON a.url_key = i.url_key
WHERE (i.published_at >= ?1 OR i.first_seen >= ?1 OR i.last_seen >= ?1)
  AND (a.url_key IS NULL
       OR (a.status = 'ok' AND a.prompt_version < ?2 AND a.attempts < ${MAX_ATTEMPTS})
       OR (a.status = 'failed' AND a.attempts < ${MAX_ATTEMPTS} AND a.updated_at < ?3))
GROUP BY i.url_key
ORDER BY priority DESC
LIMIT ?4`;

async function lastScan(env: Env): Promise<number> {
  return (await env.DB.prepare("SELECT MAX(last_run) AS t FROM source_status").first<number>("t")) ?? 0;
}

async function jobs(url: URL, env: Env, now: number): Promise<Response> {
  const limit = Math.min(MAX_JOBS, Math.max(1, Number(url.searchParams.get("limit")) || 20));
  const version = Math.max(0, Number(url.searchParams.get("v")) || 0);
  const days = Math.min(MAX_JOB_DAYS, Math.max(1, Number(url.searchParams.get("days")) || JOB_WINDOW / DAY));
  const [rows, scan, brief] = await Promise.all([
    env.DB.prepare(JOBS_SQL).bind(now - days * DAY, version, now - RETRY_AFTER, limit).all<Record<string, unknown>>(),
    lastScan(env),
    env.DB.prepare("SELECT MAX(created_at) AS t FROM briefs").first<number>("t"),
  ]);
  const list = rows.results.map((r) => {
    const source = SOURCE_BY_ID.get(String(r.source));
    return {
      key: r.key,
      source: r.source,
      sourceName: source?.name ?? String(r.source),
      lane: source?.lane ?? "news",
      title: r.title,
      url: r.url,
      feedText: r.summary ?? null,
      metric: r.metric ?? null,
      publishedAt: r.publishedAt,
      mustReasons: JSON.parse(String(r.reasons ?? "[]")),
      topics: JSON.parse(String(r.topics ?? "[]")),
    };
  });
  return json({ now, jobs: list, scan: { at: scan, session: scan ? sessionId(scan) : null }, briefDue: scan > 0 && (brief ?? 0) < scan });
}

const RESULTS_SQL = `
INSERT INTO item_ai (url_key, status, attempts, prompt_version, model, title_vi, summary_vi, points, why, impact, kind, entities, read_full, error, updated_at)
SELECT j.key, j.status, 1, ?2, ?3, j.titleVi, j.summary, j.points, j.why, j.impact, j.kind, j.entities, j.readFull, j.error, ?4
FROM (SELECT json_extract(value, '$.key') AS key, json_extract(value, '$.status') AS status, json_extract(value, '$.titleVi') AS titleVi,
             json_extract(value, '$.summary') AS summary, json_extract(value, '$.points') AS points, json_extract(value, '$.why') AS why,
             json_extract(value, '$.impact') AS impact, json_extract(value, '$.kind') AS kind, json_extract(value, '$.entities') AS entities,
             json_extract(value, '$.readFull') AS readFull, json_extract(value, '$.error') AS error
      FROM json_each(?1)) j
WHERE EXISTS (SELECT 1 FROM items WHERE items.url_key = j.key)
ON CONFLICT(url_key) DO UPDATE SET
  -- A failed retry never replaces a good analysis; it only counts the attempt.
  status         = CASE WHEN excluded.status = 'failed' AND item_ai.status = 'ok' THEN 'ok' ELSE excluded.status END,
  attempts       = CASE WHEN excluded.status = 'failed' THEN item_ai.attempts + 1 ELSE 1 END,
  prompt_version = CASE WHEN excluded.status = 'ok' THEN excluded.prompt_version ELSE item_ai.prompt_version END,
  model          = CASE WHEN excluded.status = 'ok' THEN excluded.model ELSE item_ai.model END,
  title_vi       = CASE WHEN excluded.status = 'ok' THEN excluded.title_vi ELSE item_ai.title_vi END,
  summary_vi     = CASE WHEN excluded.status = 'ok' THEN excluded.summary_vi ELSE item_ai.summary_vi END,
  points         = CASE WHEN excluded.status = 'ok' THEN excluded.points ELSE item_ai.points END,
  why            = CASE WHEN excluded.status = 'ok' THEN excluded.why ELSE item_ai.why END,
  impact         = CASE WHEN excluded.status = 'ok' THEN excluded.impact ELSE item_ai.impact END,
  kind           = CASE WHEN excluded.status = 'ok' THEN excluded.kind ELSE item_ai.kind END,
  entities       = CASE WHEN excluded.status = 'ok' THEN excluded.entities ELSE item_ai.entities END,
  read_full      = CASE WHEN excluded.status = 'ok' THEN excluded.read_full ELSE item_ai.read_full END,
  error          = excluded.error,
  updated_at     = excluded.updated_at`;

async function results(request: Request, env: Env, now: number): Promise<Response> {
  const body = await readBody<{ model?: unknown; promptVersion?: unknown; results?: unknown }>(request);
  const model = clean(body.model, 80);
  if (!model) throw new HttpError(400, "bad_request", "Thiếu model.");
  if (!Array.isArray(body.results) || body.results.length === 0) throw new HttpError(400, "bad_request", "Thiếu results.");
  if (body.results.length > MAX_RESULTS) throw new HttpError(400, "bad_request", `Tối đa ${MAX_RESULTS} kết quả mỗi lần.`);
  const rows = body.results.flatMap((r) => cleanResult((r ?? {}) as Record<string, unknown>) ?? []);
  const promptVersion = Math.max(0, Math.floor(Number(body.promptVersion) || 0));
  if (rows.length) await env.DB.prepare(RESULTS_SQL).bind(JSON.stringify(rows), promptVersion, model, now).run();
  return json({ ok: true, accepted: rows.length, rejected: body.results.length - rows.length });
}

const BRIEF_INPUT_SQL = `
SELECT i.url_key AS key, i.source, i.title, i.url, i.reasons, MAX(i.base_score) AS score,
       a.title_vi AS titleVi, a.summary_vi AS summary, a.why, a.impact, a.kind
FROM items i JOIN item_ai a ON a.url_key = i.url_key AND a.status = 'ok'
WHERE i.published_at >= ?1 OR i.first_seen >= ?1
GROUP BY i.url_key
ORDER BY (i.reasons != '[]') DESC, COALESCE(a.impact, 0) DESC, score DESC
LIMIT 25`;

async function briefInput(env: Env, now: number): Promise<Response> {
  const rows = await env.DB.prepare(BRIEF_INPUT_SQL).bind(now - DAY).all<Record<string, unknown>>();
  return json({
    stories: rows.results.map((r) => ({
      key: r.key,
      sourceName: SOURCE_BY_ID.get(String(r.source))?.name ?? r.source,
      lane: SOURCE_BY_ID.get(String(r.source))?.lane ?? "news",
      title: r.title,
      titleVi: r.titleVi,
      url: r.url,
      summary: r.summary,
      why: r.why,
      impact: r.impact,
      kind: r.kind,
      mustReasons: JSON.parse(String(r.reasons ?? "[]")),
    })),
  });
}

async function brief(request: Request, env: Env, now: number): Promise<Response> {
  const body = await readBody<{ model?: unknown; brief?: unknown }>(request);
  const model = clean(body.model, 80);
  const input = cleanBrief((body.brief ?? {}) as Record<string, unknown>);
  if (!model || !input) throw new HttpError(400, "bad_request", "Bản tin thiếu tiêu đề, đoạn mở đầu hoặc nội dung.");
  const scan = await lastScan(env);
  const id = sessionId(scan || now);
  await env.DB.prepare(
    "INSERT INTO briefs (id, created_at, model, body) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(id) DO UPDATE SET created_at = ?2, model = ?3, body = ?4",
  ).bind(id, now, model, JSON.stringify(input)).run();
  return json({ ok: true, id });
}

async function publish(env: Env, now: number): Promise<Response> {
  const last = await env.DB.prepare("SELECT updated_at FROM kv WHERE key = 'publish'").first<number>("updated_at");
  if (last && now - last < PUBLISH_GAP) return json({ ok: true, skipped: "recent" });
  await env.DB.prepare("INSERT INTO kv (key, value, updated_at) VALUES ('publish', '{}', ?1) ON CONFLICT(key) DO UPDATE SET updated_at = ?1").bind(now).run();
  const instance = await env.CATCHUP_RUN.create({ params: { mode: "snapshot" } });
  return json({ ok: true, run: instance.id });
}

async function heartbeat(request: Request, env: Env, now: number): Promise<Response> {
  const body = await readBody<Record<string, unknown>>(request);
  const value = { lastSeen: now, model: clean(body.model, 80), version: clean(body.version, 40), note: clean(body.note, 200) };
  await env.DB.prepare("INSERT INTO kv (key, value, updated_at) VALUES ('agent', ?1, ?2) ON CONFLICT(key) DO UPDATE SET value = ?1, updated_at = ?2")
    .bind(JSON.stringify(value), now).run();
  return json({ ok: true });
}

export async function handleAgent(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const now = Date.now();
  const route = `${request.method} ${url.pathname}`;
  try {
    await authorize(request, env);
    switch (route) {
      case "GET /api/agent/jobs": return await jobs(url, env, now);
      case "POST /api/agent/results": return await results(request, env, now);
      case "GET /api/agent/brief-input": return await briefInput(env, now);
      case "POST /api/agent/brief": return await brief(request, env, now);
      case "POST /api/agent/publish": return await publish(env, now);
      case "POST /api/agent/heartbeat": return await heartbeat(request, env, now);
      case "POST /api/agent/telegram-test":
        try {
          return json(await testTelegram(env, now));
        } catch (e) {
          throw new HttpError(502, "telegram_failed", e instanceof Error ? e.message : String(e));
        }
    }
    return json({ error: { code: "not_found", message: "Không có endpoint này." } }, 404);
  } catch (e) {
    if (e instanceof HttpError) return json({ error: { code: e.code, message: e.message } }, e.status);
    console.error(JSON.stringify({ event: "agent_api_failed", route, error: e instanceof Error ? e.message : String(e) }));
    return json({ error: { code: "internal", message: "Lỗi máy chủ." } }, 500);
  }
}
