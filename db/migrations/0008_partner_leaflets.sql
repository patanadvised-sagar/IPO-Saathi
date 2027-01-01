-- 0008_partner_leaflets: partner profile (branding, address, nominee) and co-branded IPO leaflets.
-- Additive only: older code ignores the new columns and tables.

-- brokers.profile: validated JSON (lib/partner-profile.js). PAN, bank and login mobile stay in their own columns.
ALTER TABLE brokers ADD COLUMN IF NOT EXISTS profile jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE brokers ADD COLUMN IF NOT EXISTS profile_by text NOT NULL DEFAULT '';        -- '' | 'partner' | 'admin'
ALTER TABLE brokers ADD COLUMN IF NOT EXISTS profile_at timestamptz;

-- One leaflet per IPO. Everything else on it is read live from ipos.
CREATE TABLE IF NOT EXISTS ipo_leaflets (
  ipo_id       text PRIMARY KEY REFERENCES ipos(id) ON DELETE CASCADE,
  status       text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published','down')),   -- down = taken down by an admin
  fresh_shares bigint CHECK (fresh_shares >= 0),
  ofs_shares   bigint CHECK (ofs_shares >= 0),
  published_at timestamptz,
  updated_by   text NOT NULL DEFAULT '',
  updated_at   timestamptz NOT NULL DEFAULT now()
);

-- Which partner has downloaded or shared which leaflet.
CREATE TABLE IF NOT EXISTS leaflet_shares (
  ipo_id    text NOT NULL REFERENCES ipos(id) ON DELETE CASCADE,
  broker_id uuid NOT NULL REFERENCES brokers(id) ON DELETE CASCADE,
  jpg       integer NOT NULL DEFAULT 0,
  pdf       integer NOT NULL DEFAULT 0,
  whatsapp  integer NOT NULL DEFAULT 0,
  last_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (ipo_id, broker_id)
);
