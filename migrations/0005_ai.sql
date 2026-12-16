-- Reading and summaries written by the local agent on LLM Labs (Mac Studio M5), one row per story URL.
-- The agent pulls work from /api/agent/jobs and posts results back; the Worker never waits for a model.
CREATE TABLE item_ai (
  url_key        TEXT PRIMARY KEY,           -- items.url_key: one analysis serves every source that links the URL
  status         TEXT NOT NULL,              -- 'ok' | 'failed'
  attempts       INTEGER NOT NULL DEFAULT 1,
  prompt_version INTEGER NOT NULL DEFAULT 0,
  model          TEXT,
  title_vi       TEXT,
  summary_vi     TEXT,
  points         TEXT NOT NULL DEFAULT '[]', -- JSON array of short Vietnamese takeaways
  why            TEXT,                       -- why it matters to an enterprise architect in a bank
  impact         INTEGER,                    -- 1..5
  kind           TEXT,                       -- launch | research | funding | policy | security | adoption | opinion | other
  entities       TEXT NOT NULL DEFAULT '[]', -- JSON array of companies, products, models named in the article
  read_full      INTEGER NOT NULL DEFAULT 0, -- 1 when the agent read the article itself, 0 when only the feed text
  error          TEXT,
  updated_at     INTEGER NOT NULL
);
CREATE INDEX idx_item_ai_updated ON item_ai (updated_at);

-- Session brief (08:00 / 16:00) the agent writes from the analysed stories.
CREATE TABLE briefs (
  id         TEXT PRIMARY KEY,               -- e.g. 2026-12-16-am
  created_at INTEGER NOT NULL,
  model      TEXT NOT NULL,
  body       TEXT NOT NULL                   -- JSON, see AiBrief in src/types.ts
);
CREATE INDEX idx_briefs_created ON briefs (created_at);
