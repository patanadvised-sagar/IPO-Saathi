-- 0004_partners: work item 15 — brokers, customer links, applications, offers, rewards, payouts.
-- Expand only: new tables, plus a wider CHECK on sessions.kind so broker sessions can be stored.
-- Old code never writes kind 'broker', so a code rollback needs no database change.

ALTER TABLE sessions DROP CONSTRAINT IF EXISTS sessions_kind_check;
ALTER TABLE sessions ADD CONSTRAINT sessions_kind_check CHECK (kind IN ('member','admin','admin_pending','broker'));

CREATE TABLE IF NOT EXISTS brokers (
  id              uuid PRIMARY KEY,
  code            text NOT NULL UNIQUE CHECK (code ~ '^[A-Z0-9]{4,10}$'),
  name            text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  firm            text NOT NULL CHECK (length(firm) BETWEEN 1 AND 120),
  phone           text NOT NULL UNIQUE CHECK (phone ~ '^[6-9][0-9]{9}$'),
  email           text NOT NULL DEFAULT '',
  reg_no          text NOT NULL DEFAULT '',
  city            text NOT NULL DEFAULT '',
  pan_enc         text,
  pan_masked      text NOT NULL DEFAULT '',
  gstin           text NOT NULL DEFAULT '',
  bank_name       text NOT NULL DEFAULT '',
  bank_acc_enc    text,
  bank_acc_masked text NOT NULL DEFAULT '',
  ifsc            text NOT NULL DEFAULT '',
  upi             text NOT NULL DEFAULT '',
  status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  last_login_at   timestamptz
);

-- The customer's current broker (none = Direct customer).
CREATE TABLE IF NOT EXISTS customer_brokers (
  user_id   uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  broker_id uuid NOT NULL REFERENCES brokers(id),
  source    text NOT NULL CHECK (source IN ('link','code','admin')),
  linked_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS customer_brokers_broker_idx ON customer_brokers (broker_id);

CREATE TABLE IF NOT EXISTS customer_broker_history (
  id        bigserial PRIMARY KEY,
  user_id   uuid REFERENCES users(id) ON DELETE CASCADE,
  broker_id uuid REFERENCES brokers(id),
  source    text NOT NULL,
  reason    text NOT NULL DEFAULT '',
  actor     text NOT NULL DEFAULT '',
  at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS customer_broker_history_user_idx ON customer_broker_history (user_id, at DESC);

-- Applications placed through the app (bid API; admin test entries on UAT).
CREATE TABLE IF NOT EXISTS applications (
  id            uuid PRIMARY KEY,
  user_id       uuid REFERENCES users(id) ON DELETE SET NULL,
  ipo_id        text NOT NULL REFERENCES ipos(id),
  broker_id     uuid REFERENCES brokers(id),          -- the customer's broker when the bid was placed
  pan_hash      text NOT NULL DEFAULT '',
  pan_masked    text NOT NULL DEFAULT '',
  category      text NOT NULL CHECK (category IN ('retail','shni','bhni','employee','shareholder')),
  lots          integer NOT NULL CHECK (lots > 0),
  amount        integer NOT NULL CHECK (amount >= 0),
  status        text NOT NULL CHECK (status IN ('placed','applied','withdrawn','failed','allotted','not_allotted')),
  allotted_lots integer NOT NULL DEFAULT 0,
  bid_ref       text NOT NULL DEFAULT '',
  source        text NOT NULL DEFAULT 'bid_api' CHECK (source IN ('bid_api','admin_test')),
  placed_on     date NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS applications_user_idx ON applications (user_id);
CREATE INDEX IF NOT EXISTS applications_ipo_idx ON applications (ipo_id);
CREATE INDEX IF NOT EXISTS applications_broker_idx ON applications (broker_id);

CREATE TABLE IF NOT EXISTS offers (
  id            uuid PRIMARY KEY,
  kind          text NOT NULL CHECK (kind IN ('customer','commission','broker_customer')),
  broker_id     uuid REFERENCES brokers(id),          -- owner of a broker_customer offer
  name          text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  title         text NOT NULL CHECK (length(title) BETWEEN 1 AND 80),
  ipo_id        text REFERENCES ipos(id),             -- null = any IPO
  trigger       text NOT NULL CHECK (trigger IN ('applied','allotted')),
  amount        integer NOT NULL CHECK (amount BETWEEN 1 AND 100000),
  audience      text NOT NULL DEFAULT 'direct' CHECK (audience IN ('direct','all','brokers')),
  categories    text[] NOT NULL DEFAULT '{}',
  min_lots      integer NOT NULL DEFAULT 1 CHECK (min_lots >= 1),
  new_days      integer CHECK (new_days IS NULL OR new_days >= 1),
  budget        integer CHECK (budget IS NULL OR budget >= 1),
  max_rewards   integer CHECK (max_rewards IS NULL OR max_rewards >= 1),
  starts_on     date NOT NULL,
  ends_on       date NOT NULL,
  terms         text NOT NULL DEFAULT '',
  status        text NOT NULL CHECK (status IN ('draft','pending','live','paused','ended','rejected')),
  reject_reason text NOT NULL DEFAULT '',
  created_by    text NOT NULL DEFAULT '',
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CHECK (starts_on <= ends_on)
);
CREATE INDEX IF NOT EXISTS offers_status_idx ON offers (status);

CREATE TABLE IF NOT EXISTS offer_brokers (
  offer_id  uuid NOT NULL REFERENCES offers(id) ON DELETE CASCADE,
  broker_id uuid NOT NULL REFERENCES brokers(id),
  PRIMARY KEY (offer_id, broker_id)
);

CREATE TABLE IF NOT EXISTS payouts (
  id         uuid PRIMARY KEY,
  kind       text NOT NULL CHECK (kind IN ('customer','broker')),
  status     text NOT NULL CHECK (status IN ('draft','paid','cancelled')),
  up_to      date NOT NULL,
  total      integer NOT NULL DEFAULT 0,
  items      integer NOT NULL DEFAULT 0,
  created_by text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  paid_at    timestamptz
);

CREATE TABLE IF NOT EXISTS payout_items (
  id         uuid PRIMARY KEY,
  payout_id  uuid NOT NULL REFERENCES payouts(id),
  user_id    uuid REFERENCES users(id) ON DELETE SET NULL,
  broker_id  uuid REFERENCES brokers(id),
  gross      integer NOT NULL,
  deduction  integer NOT NULL DEFAULT 0,
  tds        integer NOT NULL DEFAULT 0,
  net        integer NOT NULL,
  utr        text NOT NULL DEFAULT '',
  status     text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','paid')),
  paid_at    timestamptz
);
CREATE INDEX IF NOT EXISTS payout_items_payout_idx ON payout_items (payout_id);

CREATE TABLE IF NOT EXISTS rewards (
  id             uuid PRIMARY KEY,
  offer_id       uuid NOT NULL REFERENCES offers(id),
  application_id uuid NOT NULL REFERENCES applications(id),
  beneficiary    text NOT NULL CHECK (beneficiary IN ('customer','broker')),
  user_id        uuid REFERENCES users(id) ON DELETE SET NULL,
  broker_id      uuid REFERENCES brokers(id),
  funded_by      uuid REFERENCES brokers(id),          -- set for broker_customer offers
  amount         integer NOT NULL CHECK (amount >= 0),
  status         text NOT NULL CHECK (status IN ('pending','confirmed','not_eligible','on_hold','in_payout','paid','cancelled')),
  reason         text NOT NULL DEFAULT '',
  payout_id      uuid REFERENCES payouts(id),           -- batch that pays the beneficiary
  deducted_in    uuid REFERENCES payouts(id),           -- broker batch that netted this cost (broker_customer offers)
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (offer_id, application_id, beneficiary)
);
CREATE INDEX IF NOT EXISTS rewards_status_idx ON rewards (status);
CREATE INDEX IF NOT EXISTS rewards_user_idx ON rewards (user_id);
CREATE INDEX IF NOT EXISTS rewards_broker_idx ON rewards (broker_id);
CREATE INDEX IF NOT EXISTS rewards_funded_idx ON rewards (funded_by);

-- Customer payout details (bank account number encrypted, like PANs).
CREATE TABLE IF NOT EXISTS payout_accounts (
  user_id    uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  method     text NOT NULL CHECK (method IN ('upi','bank')),
  name       text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  upi        text NOT NULL DEFAULT '',
  acc_enc    text,
  acc_masked text NOT NULL DEFAULT '',
  ifsc       text NOT NULL DEFAULT '',
  updated_at timestamptz NOT NULL DEFAULT now()
);
