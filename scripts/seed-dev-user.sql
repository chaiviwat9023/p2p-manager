-- Seed local development users (non-migration; run locally with wrangler d1 execute --local)
INSERT OR IGNORE INTO users (email, display_name, role, status) VALUES
  ('owner@example.com', 'Owner', 'owner', 'active'),
  ('staff@example.com', 'Staff', 'staff', 'active');
