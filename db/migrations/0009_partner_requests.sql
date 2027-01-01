-- 0009_partner_requests: partners sign up by themselves; the back office approves before they can sign in.
-- Additive: a request lives in its own table and becomes a brokers row only on approval, so nothing that
-- reads brokers changes. Wider CHECK on sessions.kind (older code ignores the new kind).

ALTER TABLE sessions DROP CONSTRAINT IF EXISTS sessions_kind_check;
ALTER TABLE sessions ADD CONSTRAINT sessions_kind_check CHECK (kind IN ('member','admin','admin_pending','broker','broker_applicant'));

CREATE TABLE IF NOT EXISTS partner_requests (
  id              uuid PRIMARY KEY,
  no              integer GENERATED ALWAYS AS IDENTITY (START WITH 1001),
  phone           text NOT NULL UNIQUE CHECK (phone ~ '^[6-9][0-9]{9}$'),
  phone_verified  boolean NOT NULL DEFAULT false,      -- true only when the code went out by real SMS
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','changes','rejected','approved')),
  rev             integer NOT NULL DEFAULT 1,          -- +1 on every resubmit: a decision must name the version it saw
  firm            text NOT NULL,
  name            text NOT NULL,
  email           text NOT NULL,
  city            text NOT NULL,
  reg_no          text NOT NULL,
  pan_enc         text,                                -- cleared once approved (the brokers row holds it then)
  pan_masked      text NOT NULL DEFAULT '',
  gstin           text NOT NULL DEFAULT '',
  bank_name       text NOT NULL DEFAULT '',
  bank_acc_enc    text,
  bank_acc_masked text NOT NULL DEFAULT '',
  ifsc            text NOT NULL DEFAULT '',
  profile         jsonb NOT NULL DEFAULT '{}'::jsonb,  -- bizType, addr, landmark, pincode, state
  note            text NOT NULL DEFAULT '',            -- what the back office told the applicant
  broker_id       uuid REFERENCES brokers(id),
  submitted_at    timestamptz NOT NULL DEFAULT now(),
  decided_at      timestamptz,
  decided_by      text NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS partner_requests_status_idx ON partner_requests (status, submitted_at);
