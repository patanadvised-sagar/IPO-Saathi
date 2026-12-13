-- 0001_init: first schema for IPO Saathi (new database, create-only, additive).
-- Reviewed by db-guardian. Never edit an applied migration; add a new file instead.

CREATE TABLE IF NOT EXISTS schema_migrations (
  id         text PRIMARY KEY,
  applied_at timestamptz NOT NULL DEFAULT now()
);

-- IPOs (dates stored with the full year)
CREATE TABLE IF NOT EXISTS ipos (
  id             text PRIMARY KEY,
  slug           text NOT NULL UNIQUE,
  name           text NOT NULL,
  ini            text NOT NULL DEFAULT '',
  tint           smallint NOT NULL DEFAULT 1 CHECK (tint BETWEEN 1 AND 5),
  type           text NOT NULL CHECK (type IN ('Mainboard','SME')),
  exch           text NOT NULL DEFAULT '',
  price_low      integer NOT NULL CHECK (price_low > 0),
  price_high     integer NOT NULL CHECK (price_high >= price_low),
  lot            integer NOT NULL CHECK (lot > 0),
  size_cr        numeric(12,2),
  gmp            integer NOT NULL DEFAULT 0,
  gmp_history    integer[] NOT NULL DEFAULT '{}',
  subs           jsonb,
  open_date      date NOT NULL,
  close_date     date NOT NULL,
  allot_date     date NOT NULL,
  list_date      date NOT NULL,
  listing_price  numeric(12,2),            -- numeric (not integer): seed has 167.20
  lead_managers  text NOT NULL DEFAULT '',
  registrar      text NOT NULL DEFAULT '',
  about          text NOT NULL DEFAULT '',
  logo           text,
  lock_gmp       boolean NOT NULL DEFAULT false,
  lock_subs      boolean NOT NULL DEFAULT false,
  lock_dates     boolean NOT NULL DEFAULT false,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  last_synced_at timestamptz,
  deleted_at     timestamptz,
  CHECK (open_date <= close_date AND close_date <= allot_date AND allot_date <= list_date)
);
CREATE INDEX IF NOT EXISTS ipos_live_idx ON ipos (deleted_at) WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS users (
  id           uuid PRIMARY KEY,
  phone        text NOT NULL UNIQUE,
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz
);

CREATE TABLE IF NOT EXISTS devices (
  id           uuid PRIMARY KEY,
  user_id      uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS devices_user_idx ON devices (user_id);

-- owner = 'u:<user uuid>' or 'd:<device uuid>'
CREATE TABLE IF NOT EXISTS watchlist (
  owner      text NOT NULL,
  ipo_id     text NOT NULL REFERENCES ipos(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner, ipo_id)
);
CREATE INDEX IF NOT EXISTS watchlist_ipo_idx ON watchlist (ipo_id);

CREATE TABLE IF NOT EXISTS settings (
  owner         text PRIMARY KEY,
  theme         text NOT NULL DEFAULT 'system' CHECK (theme IN ('system','light','dark')),
  alert_open    boolean NOT NULL DEFAULT true,
  alert_allot   boolean NOT NULL DEFAULT true,
  alert_listing boolean NOT NULL DEFAULT true,
  updated_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS pans (
  id         uuid PRIMARY KEY,
  user_id    uuid NOT NULL REFERENCES users(id),
  nickname   text NOT NULL CHECK (length(nickname) BETWEEN 1 AND 40),
  pan_enc    text NOT NULL,
  pan_hash   text NOT NULL,
  pan_masked text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, pan_hash)
);

CREATE TABLE IF NOT EXISTS otp_codes (
  id         uuid PRIMARY KEY,
  phone      text NOT NULL,
  code_hash  text NOT NULL,
  expires_at timestamptz NOT NULL,
  attempts   smallint NOT NULL DEFAULT 0,
  used_at    timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS otp_phone_idx ON otp_codes (phone, created_at DESC);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash text PRIMARY KEY,
  kind       text NOT NULL CHECK (kind IN ('member','admin','admin_pending')),
  subject    text NOT NULL,
  csrf       text NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS sessions_subject_idx ON sessions (subject);

CREATE TABLE IF NOT EXISTS admins (
  id              uuid PRIMARY KEY,
  email           text NOT NULL UNIQUE,
  password_hash   text NOT NULL,
  totp_secret_enc text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS login_attempts (
  id    bigserial PRIMARY KEY,
  scope text NOT NULL,
  ok    boolean NOT NULL,
  at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS login_attempts_idx ON login_attempts (scope, at DESC);

CREATE TABLE IF NOT EXISTS sync_logs (
  id             uuid PRIMARY KEY,
  ts             timestamptz NOT NULL DEFAULT now(),
  source         text NOT NULL,
  trigger        text NOT NULL CHECK (trigger IN ('manual','schedule')),
  mode           text NOT NULL CHECK (mode IN ('full','light')),
  status         text NOT NULL CHECK (status IN ('ok','error','disabled')),
  fetched        integer NOT NULL DEFAULT 0,
  added          integer NOT NULL DEFAULT 0,
  updated        integer NOT NULL DEFAULT 0,
  skipped_locked integer NOT NULL DEFAULT 0,
  duration_ms    integer NOT NULL DEFAULT 0,
  message        text NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS sync_logs_ts_idx ON sync_logs (ts DESC);

CREATE TABLE IF NOT EXISTS push_messages (
  id           uuid PRIMARY KEY,
  title        text NOT NULL CHECK (length(title) BETWEEN 1 AND 80),
  body         text NOT NULL CHECK (length(body) BETWEEN 1 AND 240),
  target       text NOT NULL,
  scheduled_at timestamptz,
  status       text NOT NULL CHECK (status IN ('sent','scheduled','stored')),
  delivered    integer,
  failed       integer,
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS audit_log (
  id     bigserial PRIMARY KEY,
  ts     timestamptz NOT NULL DEFAULT now(),
  actor  text NOT NULL,
  action text NOT NULL,
  target text NOT NULL DEFAULT '',
  detail text NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS audit_ts_idx ON audit_log (ts DESC);

CREATE TABLE IF NOT EXISTS meta (
  key        text PRIMARY KEY,
  value      jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
