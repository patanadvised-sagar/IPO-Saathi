-- 0003_ipo_details: work item 13 (additive only).
-- Extra IPO detail fields shown on the IPO page's Overview tab: issue structure (fresh issue / OFS,
-- face value, market cap, promoter holding), reservation split, objects of the issue, offer
-- documents and the refund / demat-credit dates. Stored as one validated JSON object so a code
-- rollback never needs a DB change (older code simply ignores the column).
ALTER TABLE ipos ADD COLUMN IF NOT EXISTS details jsonb NOT NULL DEFAULT '{}'::jsonb;
