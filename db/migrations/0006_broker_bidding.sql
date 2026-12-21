-- 0006_broker_bidding: the partner portal's IPO section. A broker keeps their own offline clients
-- (added one by one or from a CSV) and places IPO applications for them: bulk, single, modify,
-- cancel, and prints application forms. Additive only: new tables and a sequence.
--
-- PAN and bank account are AES-256-GCM encrypted (lib/crypto-pan.js). pan_hash (HMAC) finds
-- duplicates without decrypting. A broker only ever sees their own clients.

CREATE TABLE IF NOT EXISTS broker_clients (
  id              uuid PRIMARY KEY,
  broker_id       uuid NOT NULL REFERENCES brokers(id),
  family_group    text NOT NULL DEFAULT '' CHECK (length(family_group) <= 60),
  sub_broker      text NOT NULL DEFAULT '' CHECK (length(sub_broker) <= 30),
  name            text NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  pan_enc         text NOT NULL,
  pan_hash        text NOT NULL,
  pan_masked      text NOT NULL,
  mobile          text NOT NULL DEFAULT '',
  email           text NOT NULL DEFAULT '',
  dob             date,
  dp_type         text NOT NULL CHECK (dp_type IN ('NSDL','CDSL')),
  dp_id           text NOT NULL,            -- NSDL: IN + 6 digits. CDSL: first 8 digits of the BO ID
  dp_client_id    text NOT NULL,            -- 8 digits (CDSL: last 8 digits of the BO ID)
  upi             text NOT NULL DEFAULT '',
  bank_name       text NOT NULL DEFAULT '',
  bank_acc_enc    text,
  bank_acc_masked text NOT NULL DEFAULT '',
  ifsc            text NOT NULL DEFAULT '',
  category        text NOT NULL DEFAULT 'retail' CHECK (category IN ('retail','shni','bhni','employee','shareholder')),
  status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS broker_clients_pan_uq ON broker_clients (broker_id, pan_hash);
CREATE INDEX IF NOT EXISTS broker_clients_broker_idx ON broker_clients (broker_id, status, name);

CREATE SEQUENCE IF NOT EXISTS broker_bid_seq;

-- One row per application. Until the exchange bidding link (BSE iBBS) is live, new
-- applications stay 'queued'; the connector moves them on (submitted → accepted / rejected).
CREATE TABLE IF NOT EXISTS broker_bids (
  id            uuid PRIMARY KEY,
  app_no        text NOT NULL UNIQUE,
  broker_id     uuid NOT NULL REFERENCES brokers(id),
  client_id     uuid NOT NULL REFERENCES broker_clients(id),
  ipo_id        text NOT NULL REFERENCES ipos(id),
  batch_id      uuid,                       -- same value for every row of one bulk apply
  category      text NOT NULL CHECK (category IN ('retail','shni','bhni','employee','shareholder')),
  qty           integer NOT NULL CHECK (qty > 0),
  price         integer NOT NULL CHECK (price > 0),
  cutoff        boolean NOT NULL DEFAULT false,
  amount        bigint NOT NULL CHECK (amount > 0),
  pay_mode      text NOT NULL CHECK (pay_mode IN ('upi','asba')),
  upi           text NOT NULL DEFAULT '',
  status        text NOT NULL CHECK (status IN ('queued','submitted','accepted','rejected','cancel_requested','cancelled','allotted','not_allotted')),
  allotted_qty  integer NOT NULL DEFAULT 0,
  exch_ref      text NOT NULL DEFAULT '',
  exch_msg      text NOT NULL DEFAULT '',
  history       jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
-- Exchange rule: one application per PAN per IPO. Enforced per broker here.
CREATE UNIQUE INDEX IF NOT EXISTS broker_bids_one_live_uq ON broker_bids (client_id, ipo_id) WHERE status NOT IN ('cancelled','rejected');
CREATE INDEX IF NOT EXISTS broker_bids_broker_ipo_idx ON broker_bids (broker_id, ipo_id);
