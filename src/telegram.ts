// Pushes the session brief and urgent stories to a Telegram channel.
//
// Runs as a step of the snapshot Workflow (after the agent publishes), never in a viewer's request. Every message is
// recorded in `notifications` before the next one is sent, so a retried step does not post twice.
// Needs TELEGRAM_BOT_TOKEN (secret) and TELEGRAM_CHAT_ID (var: @channel or -100… id); without both it does nothing.

import { resolveBrief, type DbItem } from "./snapshot";
import { SOURCE_BY_ID } from "./sources";
import type { AiBrief, AiBriefInput } from "./types";

const API = "https://api.telegram.org";
const MAX_TEXT = 4096;
const SITE = "https://catchup.xai.io.vn";
/** Only fresh news is worth a push; older stories read during a backfill stay on the page. */
const ALERT_WINDOW = 36 * 3_600_000;
const ALERTS_PER_RUN = 3;
/** A brief older than this belongs to an earlier session. */
const BRIEF_WINDOW = 12 * 3_600_000;

const KIND_LABEL: Record<string, string> = {
  launch: "Ra mắt", research: "Nghiên cứu", funding: "Thương vụ", policy: "Chính sách", security: "Bảo mật", adoption: "Triển khai", opinion: "Bình luận",
};

interface TelegramConfig { token: string; chat: string }

export function telegramConfig(env: Env): TelegramConfig | null {
  const e = env as { TELEGRAM_BOT_TOKEN?: string; TELEGRAM_CHAT_ID?: string };
  return e.TELEGRAM_BOT_TOKEN && e.TELEGRAM_CHAT_ID ? { token: e.TELEGRAM_BOT_TOKEN, chat: e.TELEGRAM_CHAT_ID } : null;
}

/** Telegram HTML: only &, < and > need escaping in text; quotes too inside attributes. */
export const tgEsc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const link = (url: string, text: string) => (/^https?:\/\//i.test(url) ? `<a href="${tgEsc(url)}">${tgEsc(text)}</a>` : tgEsc(text));

function vnTime(ms: number): string {
  return new Date(ms).toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh", hour: "2-digit", minute: "2-digit", day: "2-digit", month: "2-digit" });
}

/** Length as Telegram counts it: the 4096 limit applies to the text after the HTML tags and entities are parsed. */
export const visibleLength = (html: string) =>
  html.replace(/<[^>]+>/g, "").replace(/&(?:amp|lt|gt|quot);/g, "_").length;

/**
 * Keeps whole lines: Telegram rejects a message over 4096 characters, and a cut tag breaks the HTML.
 * A section heading or blank line left at the end by the cut is dropped with it.
 */
export function fit(lines: string[], tail: string[]): string {
  const out: string[] = [];
  let size = visibleLength(tail.join("\n")) + 2;
  for (const line of lines) {
    const n = visibleLength(line) + 1;
    if (size + n > MAX_TEXT) break;
    out.push(line);
    size += n;
  }
  if (out.length < lines.length) while (out.length && (out.at(-1) === "" || /^<b>[^<]*<\/b>$/.test(out.at(-1)!))) out.pop();
  return [...out, "", ...tail].join("\n");
}

export function formatBrief(b: AiBrief): string {
  const lines = [`📰 <b>Bản tin AI Catchup · ${tgEsc(vnTime(b.createdAt))}</b>`, "", `<b>${tgEsc(b.title)}</b>`, tgEsc(b.lede), ""];
  b.items.forEach((it, i) => {
    const refs = it.links.slice(0, 2).map((l, j) => link(l.u, `nguồn ${j + 1}`)).join(" · ");
    lines.push(`${i + 1}. ${tgEsc(it.text)}${refs ? ` (${refs})` : ""}`);
  });
  if (b.actions.length) lines.push("", "<b>Gợi ý cho kiến trúc sư doanh nghiệp</b>", ...b.actions.map((a) => `• ${tgEsc(a)}`));
  if (b.watch.length) lines.push("", "<b>Cần theo dõi tiếp</b>", ...b.watch.map((w) => `• ${tgEsc(w)}`));
  return fit(lines, [link(SITE, "Xem đầy đủ trên AI Catchup")]);
}

export interface AlertRow { key: string; url: string; title: string; titleVi: string | null; summary: string; why: string | null; kind: string | null; source: string }

export function formatAlert(a: AlertRow): string {
  const meta = [KIND_LABEL[a.kind ?? ""], SOURCE_BY_ID.get(a.source)?.name ?? a.source].filter(Boolean).join(" · ");
  const lines = [`🚨 <b>Cần hành động</b> · ${tgEsc(meta)}`, "", `<b>${tgEsc(a.titleVi || a.title)}</b>`, tgEsc(a.summary)];
  if (a.why) lines.push("", `<b>Vì sao quan trọng:</b> ${tgEsc(a.why)}`);
  return fit(lines, [link(a.url, "Đọc bài gốc")]);
}

async function send(cfg: TelegramConfig, text: string): Promise<number | null> {
  const res = await fetch(`${API}/bot${cfg.token}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: cfg.chat, text, parse_mode: "HTML", link_preview_options: { is_disabled: true } }),
  });
  const body = (await res.json().catch(() => ({}))) as { ok?: boolean; description?: string; result?: { message_id?: number } };
  // Throwing lets the Workflow step retry (429 flood control, 5xx); the token never appears in the error.
  if (!res.ok || !body.ok) throw new Error(`Telegram ${res.status}: ${body.description ?? "lỗi không rõ"}`);
  return body.result?.message_id ?? null;
}

async function record(env: Env, ref: string, now: number, messageId: number | null): Promise<void> {
  await env.DB.prepare("INSERT OR IGNORE INTO notifications (channel, ref, sent_at, message_id) VALUES ('telegram', ?1, ?2, ?3)").bind(ref, now, messageId).run();
}

/** Sends what has not been sent yet. Returns what it did, for the Workflow log. */
export async function pushTelegram(env: Env, now: number): Promise<{ brief: string | null; alerts: number } | { skipped: string }> {
  const cfg = telegramConfig(env);
  if (!cfg) return { skipped: "not_configured" };

  let briefId: string | null = null;
  const b = await env.DB.prepare(
    `SELECT id, created_at, model, body FROM briefs WHERE created_at >= ?1
       AND NOT EXISTS (SELECT 1 FROM notifications n WHERE n.channel = 'telegram' AND n.ref = 'brief:' || briefs.id)
     ORDER BY created_at DESC LIMIT 1`,
  ).bind(now - BRIEF_WINDOW).first<{ id: string; created_at: number; model: string; body: string }>();
  if (b) {
    const input = JSON.parse(b.body) as AiBriefInput;
    const keys = [...new Set(input.items.flatMap((it) => it.refs))];
    const items = keys.length
      ? (await env.DB.prepare(`SELECT i.url_key, i.title, i.url, i.base_score, a.title_vi AS ai_title FROM items i LEFT JOIN item_ai a ON a.url_key = i.url_key
                                WHERE i.url_key IN (SELECT value FROM json_each(?1))`).bind(JSON.stringify(keys)).all<DbItem>()).results
      : [];
    const id = await send(cfg, formatBrief(resolveBrief(b.id, b.created_at, b.model, input, items)));
    await record(env, `brief:${b.id}`, now, id);
    briefId = b.id;
  }

  const alerts = await env.DB.prepare(
    `SELECT a.url_key AS key, i.url, i.title, a.title_vi AS titleVi, a.summary_vi AS summary, a.why, a.kind, i.source, MAX(i.base_score) AS score
     FROM item_ai a JOIN items i ON i.url_key = a.url_key
     WHERE a.status = 'ok' AND a.impact = 5 AND i.published_at >= ?1
       AND NOT EXISTS (SELECT 1 FROM notifications n WHERE n.channel = 'telegram' AND n.ref = 'alert:' || a.url_key)
     GROUP BY a.url_key ORDER BY MAX(i.published_at) DESC LIMIT ${ALERTS_PER_RUN}`,
  ).bind(now - ALERT_WINDOW).all<AlertRow>();
  for (const a of alerts.results) {
    const id = await send(cfg, formatAlert(a));
    await record(env, `alert:${a.key}`, now, id);
  }
  return { brief: briefId, alerts: alerts.results.length };
}

/** One message to check the bot and the channel are wired up. */
export async function testTelegram(env: Env, now: number): Promise<{ ok: true; messageId: number | null }> {
  const cfg = telegramConfig(env);
  if (!cfg) throw new Error("Chưa đặt TELEGRAM_BOT_TOKEN hoặc TELEGRAM_CHAT_ID.");
  const id = await send(cfg, `✅ <b>AI Catchup</b> đã kết nối kênh này. Bản tin sẽ được gửi sau mỗi phiên 08:00 và 16:00, kèm cảnh báo khi có tin cần hành động.\n\n${link(SITE, "catchup.xai.io.vn")}`);
  await record(env, `test:${now}`, now, id);
  return { ok: true, messageId: id };
}
