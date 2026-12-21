-- 0006_broker_bidding: the partner portal's IPO section. A broker keeps their own offline clients
-- (added one by one or from a CSV) and places IPO applications for them: bulk, single, modify,
-- cancel, and prints application forms. Additive only: new tables and a sequence.
--
-- PAN and bank account are AES-256-GCM encrypted (lib/crypto-pan.js). pan_hash (HMAC) finds
-- duplicates without decrypting. A broker only ever sees their own clients.

CREATE TABLE IF NOT EXISTS broker_clients (
  id              uuid PRIMARY KEY,
  broker_id       uuid NOT NULL REFERENCES brokers(id),
  user_id         uuid REFERENCES users(id) ON DELETE SET NULL,   -- the same person's IPO Saathi app account, when linked
  family_group    text NOT NULL DEFAULT '' CHECK (length(family_group) <= 60),
  sub_broker      text NOT NULL DEFAULT '' CHECK (length(sub_broker) <= 30),
  name            text NOT NULL CHECK (length(name) BETWEEN 1 AND 100),   -- first applicant
  pan_enc         text NOT NULL,
  pan_hash        text NOT NULL,
  pan_masked      text NOT NULL,
  tax_status      text NOT NULL DEFAULT 'IND' CHECK (tax_status IN ('IND','HUF','NRI','CORP','TRUST','OTH')),
  mobile          text NOT NULL DEFAULT '',
  email           text NOT NULL DEFAULT '',
  address         text NOT NULL DEFAULT '' CHECK (length(address) <= 300),
  city            text NOT NULL DEFAULT '' CHECK (length(city) <= 60),
  pincode         text NOT NULL DEFAULT '',
  category        text NOT NULL DEFAULT 'retail' CHECK (category IN ('retail','hni','employee')),
  -- Several accounts per client, one marked default (isDefault):
  --   demats: [{ id, dpType: NSDL|CDSL, dpId, clientId, isDefault }]
  --   banks:  [{ id, bankName, branch, ifsc, accEnc (AES-GCM), accMasked, isDefault }]
  --   upis:   [{ id, upi, isDefault }]
  demats          jsonb NOT NULL DEFAULT '[]'::jsonb,
  banks           jsonb NOT NULL DEFAULT '[]'::jsonb,
  upis            jsonb NOT NULL DEFAULT '[]'::jsonb,
  active          boolean NOT NULL DEFAULT true,                          -- Active / InActive
  remarks         text NOT NULL DEFAULT '' CHECK (length(remarks) <= 300),
  source          text NOT NULL DEFAULT 'manual' CHECK (source IN ('manual','upload','apply')),
  status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS broker_clients_pan_uq ON broker_clients (broker_id, pan_hash);
CREATE INDEX IF NOT EXISTS broker_clients_broker_idx ON broker_clients (broker_id, status, name);
CREATE INDEX IF NOT EXISTS broker_clients_mobile_idx ON broker_clients (mobile) WHERE status = 'active' AND mobile <> '';
CREATE INDEX IF NOT EXISTS broker_clients_user_idx ON broker_clients (user_id) WHERE user_id IS NOT NULL;

-- A client of the broker who signs in to the app is linked to that broker as a customer ('client').
ALTER TABLE customer_brokers DROP CONSTRAINT IF EXISTS customer_brokers_source_check;
ALTER TABLE customer_brokers ADD CONSTRAINT customer_brokers_source_check CHECK (source IN ('link','code','admin','client'));

-- Client bulk upload history. Each row's data is kept encrypted (it holds PAN and account no.).
CREATE TABLE IF NOT EXISTS broker_client_uploads (
  id          uuid PRIMARY KEY,
  broker_id   uuid NOT NULL REFERENCES brokers(id),
  file_name   text NOT NULL DEFAULT '',
  total       integer NOT NULL DEFAULT 0,
  valid       integer NOT NULL DEFAULT 0,
  invalid     integer NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS broker_client_uploads_broker_idx ON broker_client_uploads (broker_id, created_at DESC);
CREATE TABLE IF NOT EXISTS broker_client_upload_rows (
  id          bigserial PRIMARY KEY,
  upload_id   uuid NOT NULL REFERENCES broker_client_uploads(id) ON DELETE CASCADE,
  broker_id   uuid NOT NULL REFERENCES brokers(id),
  line        integer NOT NULL,
  valid       boolean NOT NULL,
  result      text NOT NULL DEFAULT '',     -- added | updated | deactivated | invalid
  data_enc    text NOT NULL,
  remarks     text NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS broker_client_upload_rows_idx ON broker_client_upload_rows (broker_id, valid, id DESC);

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
  category      text NOT NULL CHECK (category IN ('retail','hni','employee')),
  qty           integer NOT NULL CHECK (qty > 0),
  price         integer NOT NULL CHECK (price > 0),
  cutoff        boolean NOT NULL DEFAULT false,
  amount        bigint NOT NULL CHECK (amount > 0),
  pay_mode      text NOT NULL CHECK (pay_mode IN ('upi','asba')),
  upi           text NOT NULL DEFAULT '',
  -- Accounts used for this application (copied from the client when placed / modified)
  dp_type       text NOT NULL DEFAULT '',
  dp_id         text NOT NULL DEFAULT '',
  dp_client_id  text NOT NULL DEFAULT '',
  bank_name     text NOT NULL DEFAULT '',
  bank_branch   text NOT NULL DEFAULT '',
  bank_acc_enc  text,
  bank_ifsc     text NOT NULL DEFAULT '',
  source        text NOT NULL DEFAULT 'broker' CHECK (source IN ('broker','link')),
  -- Exchange detail for accepted bids (Bid status screen):
  --   pan_dp_mismatch | mandate_accepted | mandate_pending | mandate_declined | mandate_rejected | not_received
  sub_status    text NOT NULL DEFAULT '',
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
