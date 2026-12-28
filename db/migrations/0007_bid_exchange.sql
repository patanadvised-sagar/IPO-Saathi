-- 0007_bid_exchange: which exchange an application goes to, and a send lock so it is sent once.
-- Shared by the BSE iBBS and NSE eIPO bid senders (lib/bid-routing.js). Additive only.
--
-- exchange        '' (not routed: never sent automatically) | 'BSE' | 'NSE'. Stamped from the admin's routing
--                 setting when the application is placed. Locked once the application has been sent.
-- exch_state      '' idle · 'sending' claimed by a sender · 'unknown' a send got no answer: the sender must
--                 ask the exchange before sending again.
-- exch_claimed_at when the current claim was taken (a 'sending' claim older than 5 minutes becomes 'unknown').
-- exch_checked_at last status poll at the exchange (spaces out polling).
-- While exch_state <> '' partners can't modify or cancel (lib/broker-ipo.js answers 409).
ALTER TABLE broker_bids ADD COLUMN IF NOT EXISTS exchange text NOT NULL DEFAULT '';
ALTER TABLE broker_bids ADD COLUMN IF NOT EXISTS exch_state text NOT NULL DEFAULT '';
ALTER TABLE broker_bids ADD COLUMN IF NOT EXISTS exch_claimed_at timestamptz;
ALTER TABLE broker_bids ADD COLUMN IF NOT EXISTS exch_checked_at timestamptz;
ALTER TABLE broker_bids DROP CONSTRAINT IF EXISTS broker_bids_exchange_check;
ALTER TABLE broker_bids ADD CONSTRAINT broker_bids_exchange_check CHECK (exchange IN ('', 'BSE', 'NSE'));
ALTER TABLE broker_bids DROP CONSTRAINT IF EXISTS broker_bids_exch_state_check;
ALTER TABLE broker_bids ADD CONSTRAINT broker_bids_exch_state_check CHECK (exch_state IN ('', 'sending', 'unknown'));
CREATE INDEX IF NOT EXISTS broker_bids_outbox_idx ON broker_bids (exchange, status) WHERE exchange <> '';

-- The exchange is set once, when the application is inserted, and never changes afterwards (so old
-- applications saved with '' can never be routed and sent later).
CREATE OR REPLACE FUNCTION broker_bids_exchange_lock() RETURNS trigger AS $$
BEGIN
  IF NEW.exchange IS DISTINCT FROM OLD.exchange THEN
    RAISE EXCEPTION 'broker_bids.exchange can only be set when the application is placed (app %)', OLD.app_no
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS broker_bids_exchange_lock ON broker_bids;
CREATE TRIGGER broker_bids_exchange_lock BEFORE UPDATE OF exchange ON broker_bids
  FOR EACH ROW EXECUTE FUNCTION broker_bids_exchange_lock();
