/**
 * "security" holds advisories for AI libraries, "threats" security press (AI-related attacks and major incidents),
 * "kev" vulnerabilities CISA has confirmed are being exploited, "vnbank" information security at Vietnamese banks
 * and financial institutions.
 */
export type Lane = "labs" | "github" | "models" | "papers" | "community" | "news" | "tools" | "industry" | "security" | "threats" | "kev" | "vnbank";

export type SourceKind =
  | "rss"
  | "gh-trending"
  | "gh-search"
  | "gh-release"
  | "hn"
  | "hf-models"
  | "hf-papers"
  | "openrouter"
  | "lobsters"
  | "anthropic"
  | "meta"
  | "gh-advisory"
  | "kev";

export interface Source {
  id: string;
  name: string;
  lane: Lane;
  /** 1 = primary/official, 2 = strong curated signal, 3 = broad and noisy. */
  tier: 1 | 2 | 3;
  kind: SourceKind;
  url: string;
  /** Drop items that do not match the AI relevance rule (for general-purpose feeds). */
  aiFilter?: boolean;
  /** Item stays "active" for as long as the source keeps listing it (trending lists). */
  live?: boolean;
  /** Read only this many bytes of a newest-first response. */
  maxBytes?: number;
  /** Read more entries than the default 40: for busy general feeds scanned only twice a day. */
  maxItems?: number;
  /** Every AI story from this trade publication belongs to this industry. */
  sector?: string;
  /** General trade press mentions AI in passing, so AI must be in the headline itself. */
  aiInTitle?: boolean;
}

export interface RawItem {
  title: string;
  url: string;
  summary?: string;
  publishedAt?: number;
  signal?: number;
  metric?: string;
  discussUrl?: string;
}

export interface Row {
  id: string;
  title: string;
  url: string;
  source: string;
  sourceName: string;
  lane: Lane;
  /** Activity time used for filtering and decay (last_seen for live sources). */
  t: number;
  firstSeen: number;
  live: boolean;
  metric: string | null;
  summary: string | null;
  discussUrl: string | null;
  topics: string[];
  orgs: string[];
  sectors: string[];
  reasons: string[];
  also: string[];
  score: number;
  /** Groups one story across sources; joins the agent's analysis. */
  urlKey?: string;
  /** Reading by the local model on LLM Labs, when it has analysed this story. */
  ai?: RowAi;
}

/** What the local agent wrote about one story. Short keys: this travels in every row of the snapshot. */
export interface RowAi {
  /** Vietnamese headline. */
  vi: string | null;
  /** Vietnamese summary, 2–4 sentences. */
  sum: string;
  /** Key takeaways. */
  pts: string[];
  /** Why it matters to an enterprise architect in a bank. */
  why: string | null;
  /** Impact for that reader, 1 (background) to 5 (act now). */
  imp: number | null;
  kind: string | null;
  ent: string[];
  /** True when the article itself was read, false when only the feed text was available. */
  full: boolean;
}

/** A session brief as the agent posts it; refs are story url_keys. */
export interface AiBriefInput {
  title: string;
  lede: string;
  items: { text: string; refs: string[] }[];
  watch: string[];
  actions: string[];
}

/** A session brief with its references resolved to links, as the page shows it. */
export interface AiBrief {
  id: string;
  createdAt: number;
  model: string;
  title: string;
  lede: string;
  items: { text: string; links: { n: string; u: string; k: string }[] }[];
  watch: string[];
  actions: string[];
}

/** Last check-in of the local agent; operational only, never shown on the page. */
export interface AgentStatus {
  lastSeen: number;
  model: string | null;
  version: string | null;
  note: string | null;
  analysed24h: number;
  pending: number;
}

export interface MomentumBar {
  n: string; // name
  u: string; // url
  v: number; // value
  d: string; // description
}

export interface DebatePoint {
  n: string; // title
  u: string; // discussion url
  p: number; // points
  c: number; // comments
  t: number; // epoch seconds
  tp: number[]; // topic indexes
  o: number[]; // org indexes
}

/** Everything the charts need; filtered in the browser so all charts agree on one slice. */
export interface Story {
  dataStart: number;
  topics: { key: string; label: string }[];
  orgs: { key: string; label: string }[];
  sectors: { key: string; label: string }[];
  /** Publisher names, referenced by index from pulse and banking rows. */
  sources: string[];
  /**
   * One entry per dated story: [epoch seconds, topic indexes, org indexes, 1 if from a lab's own channel,
   * sector indexes, title, url, publisher index]. Titles and links let every count open its list.
   */
  pulse: [number, number[], number[], 0 | 1, number[], string, string, number][];
  banking: {
    themes: { key: string; label: string }[];
    banks: string[];
    /** One entry per banking story: [epoch seconds, theme indexes, bank indexes, title, url, publisher index]. */
    rows: [number, number[], number[], string, string, number][];
  };
  momentum: { today: MomentumBar[]; week: MomentumBar[]; fresh: MomentumBar[]; hf: MomentumBar[] };
  debate: DebatePoint[];
  headline: { text: string; em?: boolean }[];
  deck: string;
}

export interface Snapshot {
  generatedAt: number;
  must: Row[];
  lanes: Record<Lane, Row[]>;
  topics: { key: string; label: string; count: number; prev: number }[];
  entities: { name: string; sources: number; url: string }[];
  /** True once the database covers 14+ days, so week-over-week deltas are meaningful. */
  deltaReady: boolean;
  health: { id: string; name: string; ok: boolean; lastOk: number; err: string | null; count: number }[];
  /** Announced model shutdowns, soonest first. */
  lifecycle?: LifecycleEntry[];
  /** Strongest AI-in-banking stories, across every channel. */
  banking?: Row[];
  story?: Story;
  /** Latest session brief from the local agent. */
  brief?: AiBrief;
  agent?: AgentStatus;
}

/** A model shutdown date as published on a provider's deprecations page. */
export interface LifecycleSource {
  id: string;
  provider: string;
  /** Machine-readable (Markdown) version of the page. */
  url: string;
  /** The page a reader should open. */
  page: string;
}

export interface LifecycleEntry {
  provider: string;
  model: string;
  retiresAt: number;
  replacement: string;
  url: string;
}
