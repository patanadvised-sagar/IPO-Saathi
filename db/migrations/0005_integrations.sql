-- 0005_integrations: settings for outside data connections, edited from the back office
-- (Integrations screen). Additive only.
-- config:  plain settings (ids, URLs, switches). Shown to the admin.
-- secrets: passwords, each AES-256-GCM encrypted with a key derived from PAN_ENC_KEY
--          (lib/crypto-pan.js, purpose "integration:<name>"). Never sent to the browser.
-- status:  results of the last connection test / password change (no secrets).
CREATE TABLE IF NOT EXISTS integration_settings (
  name       text PRIMARY KEY,
  config     jsonb NOT NULL DEFAULT '{}'::jsonb,
  secrets    jsonb NOT NULL DEFAULT '{}'::jsonb,
  status     jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by text NOT NULL DEFAULT ''
);
