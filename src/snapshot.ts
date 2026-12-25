import { decayed, entitiesIn, isVnFinanceRow, LANE_SOURCE_CAP, MUST_LANE_CAP, orgsOf, TOPICS, vnInstitutionsIn } from "./rules";
import { JOB_WINDOW } from "./agent-api";
import { buildStory } from "./story";
import { LIFECYCLE_SOURCES, SOURCE_BY_ID, SOURCES } from "./sources";
import type { AgentStatus, AiBrief, AiBriefInput, Lane, LifecycleEntry, Row, RowAi, Snapshot } from "./types";

const DAY = 86_400_000;
const LANE_SIZE = 30;
/** The security pane lists its whole 14-day window. */
const LANE_SIZE_BY: Partial<Record<Lane, number>> = { threats: 80, kev: 60, security: 60, vnbank: 60 };
const BANKING_SIZE = 20;
const MUST_SIZE = 10;
const MUST_WINDOW = 7 * DAY;
const ENTITY_WINDOW = 3 * DAY;
const ENTITY_MUST_SOURCES = 3;

export interface DbItem {
  signal?: number;
  id: string; source: string; url_key: string; title: string; url: string; summary: string | null;
  published_at: number; first_seen: number; last_seen: number; metric: string | null; discuss_url: string | null;
  topics: string; sectors?: string; base_score: number; reasons: string;
  /** Joined from item_ai when the local agent has read the story. */
  ai_summary?: string | null; ai_title?: string | null; ai_points?: string | null; ai_why?: string | null;
  ai_impact?: number | null; ai_kind?: string | null; ai_entities?: string | null; ai_full?: number | null;
}

/** Impact the model gives a story for a bank's enterprise architect adds to its rank; 5 alone makes it must-see. */
export const IMPACT_BONUS: Record<number, number> = { 4: 6, 5: 12 };
export const IMPACT_REASON = "Tác động cao với ngân hàng";

function parseList(raw: string | null | undefined): string[] {
  try {
    const v = JSON.parse(raw ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

export function aiOf(item: DbItem): RowAi | undefined {
  if (!item.ai_summary) return undefined;
  return {
    vi: item.ai_title ?? null, sum: item.ai_summary, pts: parseList(item.ai_points), why: item.ai_why ?? null,
    imp: item.ai_impact ?? null, kind: item.ai_kind ?? null, ent: parseList(item.ai_entities), full: item.ai_full === 1,
  };
}

/** Brief references are url_keys; the page needs titles and links. Unknown keys are dropped. */
export function resolveBrief(id: string, createdAt: number, model: string, input: AiBriefInput, items: DbItem[]): AiBrief {
  const byKey = new Map<string, DbItem>();
  for (const item of items) if (!byKey.has(item.url_key) || item.base_score > byKey.get(item.url_key)!.base_score) byKey.set(item.url_key, item);
  return {
    id, createdAt, model, title: input.title, lede: input.lede, watch: input.watch ?? [], actions: input.actions ?? [],
    items: input.items.map((it) => ({
      text: it.text,
      links: it.refs.flatMap((k) => {
        const item = byKey.get(k);
        return item && /^https?:\/\//i.test(item.url) ? [{ n: item.ai_title || item.title, u: item.url, k }] : [];
      }),
    })),
  };
}

const LANES: Lane[] = ["labs", "github", "models", "papers", "community", "news", "tools", "industry", "security", "threats", "kev", "vnbank"];

/** Security news (Vietnamese finance included) and exploited CVEs that are not about AI: shown in the security pane, kept out of AI statistics. */
export function isOffTrack(row: Pick<Row, "lane" | "topics">): boolean {
  return (row.lane === "threats" || row.lane === "kev" || row.lane === "vnbank") && !row.topics.includes("aisec");
}

export function buildSnapshot(items: DbItem[], statuses: { id: string; last_ok: number; last_err: string | null; last_count: number }[], oldestSeen: number, now: number): Snapshot {
  // Group one story across sources; the strongest copy represents it.
  const stories = new Map<string, Row>();
  const storyByTitle = new Map<string, string>();
  const entitySources = new Map<string, { name: string; sources: Set<string>; best: Row | null }>();
  const counts = new Map<string, { count: number; prev: number }>();

  for (const item of items) {
    const source = SOURCE_BY_ID.get(item.source);
    if (!source) continue; // Source removed from config: its rows simply age out.
    const live = source.live === true;
    const t = live ? item.last_seen : item.published_at;
    const age = now - t;

    const topics = JSON.parse(item.topics) as string[];
    for (const topic of topics) {
      const c = counts.get(topic) ?? { count: 0, prev: 0 };
      if (age <= 7 * DAY) c.count += 1;
      else if (age <= 14 * DAY) c.prev += 1;
      counts.set(topic, c);
    }

    if (age > 14 * DAY) continue;
    // International press on a Vietnamese bank belongs in the Vietnamese-finance list too.
    const lane = isVnFinanceRow(source.lane, item.metric) ? "vnbank" : source.lane;
    const row: Row = {
      id: item.id, title: item.title, url: item.url, source: source.id, sourceName: source.name, lane,
      t, firstSeen: item.first_seen, live, metric: item.metric, summary: item.summary, discussUrl: item.discuss_url,
      topics, orgs: isOffTrack({ lane: source.lane, topics }) ? [] : orgsOf(item.title), sectors: JSON.parse(item.sectors ?? "[]") as string[], reasons: JSON.parse(item.reasons) as string[], also: [],
      score: decayed(item.base_score, age, lane),
      urlKey: item.url_key,
    };
    const ai = aiOf(item);
    if (ai) {
      row.ai = ai;
      row.score += IMPACT_BONUS[ai.imp ?? 0] ?? 0;
      if (ai.imp === 5 && !isOffTrack(row) && source.lane !== "tools") row.reasons = [...row.reasons, IMPACT_REASON];
    }

    // Labs cross-post the same announcement under different URLs, so an identical title is the same story.
    const titleKey = item.title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
    // Security outlets cover one CVE under different headlines: the CVE is the story.
    const cve = source.lane === "threats" ? /\bCVE-\d{4}-\d{4,}\b/.exec(item.metric ?? "")?.[0] : undefined;
    const storyKey = storyByTitle.get(titleKey) ?? (cve ? `cve:${cve}` : item.url_key);
    storyByTitle.set(titleKey, storyKey);
    const existing = stories.get(storyKey);
    if (!existing) {
      stories.set(storyKey, row);
    } else {
      const [top, other] = row.score > existing.score ? [row, existing] : [existing, row];
      if (top.sourceName !== other.sourceName && !top.also.includes(other.sourceName)) top.also.push(other.sourceName, ...other.also.filter((a) => !top.also.includes(a)));
      top.reasons = [...new Set([...top.reasons, ...other.reasons])];
      top.topics = [...new Set([...top.topics, ...other.topics])];
      top.orgs = [...new Set([...top.orgs, ...other.orgs])];
      top.sectors = [...new Set([...top.sectors, ...other.sectors])];
      top.discussUrl ??= other.discussUrl;
      top.ai ??= other.ai;
      top.firstSeen = Math.min(top.firstSeen, other.firstSeen);
      top.t = Math.max(top.t, other.t);
      stories.set(storyKey, top);
    }
  }

  const rows = [...stories.values()];
  for (const row of rows) row.score += row.also.length * 6;

  // A model named by several independent sources is news, whichever article reports it.
  for (const row of rows) {
    if (now - row.t > ENTITY_WINDOW || row.lane === "tools" || row.lane === "kev" || isOffTrack(row)) continue;
    for (const { key, name } of entitiesIn(row.title)) {
      const e = entitySources.get(key) ?? { name, sources: new Set<string>(), best: null };
      e.sources.add(row.sourceName);
      for (const a of row.also) e.sources.add(a);
      if (!e.best || row.score > e.best.score) e.best = row;
      entitySources.set(key, e);
    }
  }
  const hotEntities = [...entitySources.values()].filter((e) => e.sources.size >= 2).sort((a, b) => b.sources.size - a.sources.size).slice(0, 8);
  for (const e of hotEntities) {
    if (e.sources.size >= ENTITY_MUST_SOURCES && e.best) e.best.reasons = [...new Set([...e.best.reasons, `${e.sources.size} trang tin cùng nhắc ${e.name}`])];
  }

  const byScore = (a: Row, b: Row) => b.score - a.score;
  const lanes = Object.fromEntries(LANES.map((l) => [l, [] as Row[]])) as Record<Lane, Row[]>;
  for (const row of rows) lanes[row.lane].push(row);
  for (const lane of LANES) {
    lanes[lane].sort(byScore);
    if (lane === "tools") {
      // Releases are a status board: newest per project, freshest first.
      const latest = new Map<string, Row>();
      for (const r of lanes.tools.sort((a, b) => b.t - a.t)) if (!latest.has(r.source)) latest.set(r.source, r);
      lanes.tools = [...latest.values()];
    }
    const cap = LANE_SOURCE_CAP[lane];
    if (cap) {
      const seen = new Map<string, number>();
      lanes[lane] = lanes[lane].filter((r) => {
        const n = (seen.get(r.source) ?? 0) + 1;
        seen.set(r.source, n);
        return n <= cap;
      });
    }
    lanes[lane] = lanes[lane].slice(0, LANE_SIZE_BY[lane] ?? LANE_SIZE);
  }

  const perLane = new Map<Lane, number>();
  const mustByEntity = new Map<string, Row>();
  const must = rows
    .filter((r) => r.reasons.length > 0 && now - r.t <= MUST_WINDOW)
    .sort(byScore)
    .filter((r) => {
      // Differently titled reports of one model launch take a single slot; the top one keeps all the reasons.
      // Several reports of one bank's incident do too: the institution is the story.
      const entities: { key: string }[] = r.lane === "vnbank" ? vnInstitutionsIn(r.title).map((n) => ({ key: `vn:${n}` })) : entitiesIn(r.title);
      const kept = entities.map((e) => mustByEntity.get(e.key)).find(Boolean);
      if (kept) {
        kept.reasons = [...new Set([...kept.reasons, ...r.reasons])];
        kept.discussUrl ??= r.discussUrl;
        kept.ai ??= r.ai;
        return false;
      }
      for (const e of entities) mustByEntity.set(e.key, r);
      const n = perLane.get(r.lane) ?? 0;
      perLane.set(r.lane, n + 1);
      return n < MUST_LANE_CAP[r.lane];
    })
    .slice(0, MUST_SIZE);

  const statusById = new Map(statuses.map((s) => [s.id, s]));
  return {
    generatedAt: now,
    must,
    lanes,
    topics: TOPICS.map((t) => ({ key: t.key, label: t.label, count: counts.get(t.key)?.count ?? 0, prev: counts.get(t.key)?.prev ?? 0 }))
      .filter((t) => t.count > 0)
      .sort((a, b) => b.count - a.count),
    entities: hotEntities.map((e) => ({ name: e.name, sources: e.sources.size, url: e.best?.url ?? "#" })),
    banking: rows.filter((r) => r.sectors.includes("banking")).sort(byScore).slice(0, BANKING_SIZE),
    story: buildStory(rows.filter((r) => !isOffTrack(r)), items, hotEntities.map((e) => ({ name: e.name, sources: e.sources.size })), oldestSeen, now),
    deltaReady: oldestSeen > 0 && now - oldestSeen >= 14 * DAY,
    health: [...SOURCES, ...LIFECYCLE_SOURCES.map((l) => ({ id: l.id, name: `Lịch ngừng · ${l.provider}` }))].map((s) => {
      const st = statusById.get(s.id);
      return { id: s.id, name: s.name, ok: !!st && !st.last_err && st.last_ok > 0, lastOk: st?.last_ok ?? 0, err: st?.last_err ?? null, count: st?.last_count ?? 0 };
    }),
  };
}

export async function rebuildSnapshot(env: Env, now: number): Promise<void> {
  const [items, statuses, oldest, lifecycle, brief, agent, analysed] = await env.DB.batch([
    env.DB.prepare(`SELECT i.id, i.source, i.url_key, i.title, i.url, i.summary, i.published_at, i.first_seen, i.last_seen, i.signal, i.metric, i.discuss_url,
                           i.topics, i.orgs, i.sectors, i.base_score, i.reasons,
                           a.summary_vi AS ai_summary, a.title_vi AS ai_title, a.points AS ai_points, a.why AS ai_why, a.impact AS ai_impact,
                           a.kind AS ai_kind, a.entities AS ai_entities, a.read_full AS ai_full
                    FROM items i LEFT JOIN item_ai a ON a.url_key = i.url_key AND a.status = 'ok'
                    WHERE i.published_at >= ?1 OR i.last_seen >= ?1 ORDER BY i.published_at DESC LIMIT 2500`).bind(now - 14 * DAY),
    env.DB.prepare("SELECT id, last_ok, last_err, last_count FROM source_status"),
    env.DB.prepare("SELECT MIN(first_seen) AS oldest FROM items"),
    // Shutdowns from the last 30 days stay visible as "đã ngừng"; rows a page no longer lists drop out after a week.
    env.DB.prepare(`SELECT provider, model, retires_at AS retiresAt, COALESCE(replacement, '') AS replacement, url FROM lifecycle
                    WHERE retires_at >= ?1 AND last_seen >= ?2
                    ORDER BY retires_at < ?3, CASE WHEN retires_at >= ?3 THEN retires_at ELSE -retires_at END
                    LIMIT 80`).bind(now - 30 * DAY, now - 7 * DAY, now),
    // A brief older than two days describes a different news cycle: better none than a stale one.
    env.DB.prepare("SELECT id, created_at, model, body FROM briefs WHERE created_at >= ?1 ORDER BY created_at DESC LIMIT 1").bind(now - 2 * DAY),
    env.DB.prepare("SELECT value FROM kv WHERE key = 'agent'"),
    env.DB.prepare(`SELECT
                      (SELECT COUNT(*) FROM item_ai WHERE status = 'ok' AND updated_at >= ?1) AS analysed,
                      (SELECT COUNT(DISTINCT i.url_key) FROM items i LEFT JOIN item_ai a ON a.url_key = i.url_key
                        WHERE (i.published_at >= ?2 OR i.first_seen >= ?2) AND a.url_key IS NULL) AS pending`).bind(now - DAY, now - JOB_WINDOW),
  ]);
  const snapshot = buildSnapshot(
    items!.results as unknown as DbItem[],
    statuses!.results as { id: string; last_ok: number; last_err: string | null; last_count: number }[],
    (oldest!.results[0] as { oldest: number | null } | undefined)?.oldest ?? 0,
    now,
  );
  snapshot.lifecycle = lifecycle!.results as unknown as LifecycleEntry[];
  const b = brief!.results[0] as { id: string; created_at: number; model: string; body: string } | undefined;
  if (b) snapshot.brief = resolveBrief(b.id, b.created_at, b.model, JSON.parse(b.body) as AiBriefInput, items!.results as unknown as DbItem[]);
  const a = agent!.results[0] as { value: string } | undefined;
  const counts = analysed!.results[0] as { analysed: number; pending: number } | undefined;
  if (a) {
    const seen = JSON.parse(a.value) as Omit<AgentStatus, "analysed24h" | "pending">;
    snapshot.agent = { ...seen, analysed24h: counts?.analysed ?? 0, pending: counts?.pending ?? 0 };
  }
  await env.DB.prepare("INSERT INTO kv (key, value, updated_at) VALUES ('snapshot', ?1, ?2) ON CONFLICT(key) DO UPDATE SET value = ?1, updated_at = ?2")
    .bind(JSON.stringify(snapshot), now).run();
}
