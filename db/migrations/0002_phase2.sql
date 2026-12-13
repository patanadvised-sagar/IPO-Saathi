-- 0002_phase2: revision 2 items P1–P3/P6 (additive only).

CREATE TABLE IF NOT EXISTS push_subscriptions (
  id         uuid PRIMARY KEY,
  owner      text NOT NULL,                 -- 'u:<uuid>' or 'd:<uuid>'
  endpoint   text NOT NULL UNIQUE,
  p256dh     text NOT NULL,
  auth       text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  failed_at  timestamptz                    -- set on 404/410; skipped afterwards
);
CREATE INDEX IF NOT EXISTS push_subscriptions_owner_idx ON push_subscriptions (owner);

CREATE TABLE IF NOT EXISTS reminders (
  owner      text NOT NULL,
  ipo_id     text NOT NULL REFERENCES ipos(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner, ipo_id)
);

-- Remembered broker key (P1). No bid data is stored.
ALTER TABLE settings ADD COLUMN IF NOT EXISTS broker text;
