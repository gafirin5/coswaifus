-- Coswaifus gateway: shortlink table (links) + global settings table (settings).
-- Both drivers consume the same shape:
--   local driver -> storage/gateway.json (see server/storage.mjs)
--   Supabase driver -> PostgREST tables created by this migration (see server/supabase-store.mjs)

CREATE TABLE IF NOT EXISTS links (
  slug            VARCHAR(8) PRIMARY KEY,             -- 6-8 lowercase alnum (see shared/gateway.mjs GATEWAY_SLUG_RE)
  destination_url TEXT NOT NULL,                        -- destination URL, never exposed to visitors before verification
  target_label    TEXT NOT NULL DEFAULT '',           -- optional label for the visitor ("TeraBox", "Gofile", ...)
  click_count     INTEGER NOT NULL DEFAULT 0,
  is_active       BOOLEAN NOT NULL DEFAULT TRUE,
  vip_direct_url  TEXT,                               -- optional VIP crypto/direct URL served after verification
  created_at      BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
  key   VARCHAR(64) PRIMARY KEY,
  value TEXT NOT NULL
);

-- Security: destination URLs must never be readable with the public anon key.
-- Both tables are accessed only by the server with the service-role key, which
-- bypasses RLS. RLS is enabled with NO policies so anon/authenticated clients
-- cannot read or write either table directly.
ALTER TABLE links ENABLE ROW LEVEL SECURITY;
ALTER TABLE settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE links FROM anon, authenticated;
REVOKE ALL ON TABLE settings FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE links TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE settings TO service_role;

-- Seed documentation: the default global smartlinks list (newline-separated URLs).
-- The row may be absent on first boot; the gateway service falls back to defaults.
-- INSERT INTO settings (key, value) VALUES ('global_smartlink_url', '');
-- INSERT INTO settings (key, value) VALUES ('ad_banner_160x600', '');
-- INSERT INTO settings (key, value) VALUES ('ad_banner_160x300', '');
-- INSERT INTO settings (key, value) VALUES ('ad_banner_728x90', '');
-- INSERT INTO settings (key, value) VALUES ('ad_banner_468x60', '');
-- INSERT INTO settings (key, value) VALUES ('ad_banner_300x250', '');
-- INSERT INTO settings (key, value) VALUES ('ad_banner_320x50', '');
-- INSERT INTO settings (key, value) VALUES ('ad_native', '');
-- INSERT INTO settings (key, value) VALUES ('ad_social_bar', '');
