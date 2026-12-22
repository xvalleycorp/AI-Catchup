-- What has been pushed to which channel, so a retried or repeated send never posts twice.
CREATE TABLE notifications (
  channel    TEXT NOT NULL,           -- 'telegram'
  ref        TEXT NOT NULL,           -- 'brief:<id>' | 'alert:<url_key>' | 'test:<time>'
  sent_at    INTEGER NOT NULL,
  message_id INTEGER,
  PRIMARY KEY (channel, ref)
);
