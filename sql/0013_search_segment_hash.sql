-- 0013: hash of what a segment was built from. Every poll refreshes the running session's index rows, mostly to the same
-- values; equal hash = no rewrite of its ~50,000 posting rows and no reload in the web process.
alter table search_segment add column if not exists content_hash text;
