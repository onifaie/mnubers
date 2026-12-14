-- Phase 3: catalog management, admin roles, Salla Telegram-ID field.

-- The store already has a required "Telegram ID" field on every product: link orders through it.
ALTER TYPE order_link_method ADD VALUE IF NOT EXISTS 'telegram_id_field';

-- Default admin roles. '*' = every permission.
INSERT INTO admin_roles (code, name, permissions) VALUES
  ('owner',   'المالك',       ARRAY['*']),
  ('manager', 'مدير',         ARRAY['platforms.read','platforms.write','plans.read','plans.write','products.read','products.write','telegram.read','telegram.write','audit.read']),
  ('support', 'الدعم الفني',  ARRAY['platforms.read','plans.read','products.read','telegram.read']),
  ('viewer',  'مشاهد',        ARRAY['platforms.read','plans.read','products.read','telegram.read'])
ON CONFLICT (code) DO NOTHING;

INSERT INTO system_settings (key, value) VALUES
  ('salla.telegram_id_option_names', '["معرف التلجرام","معرّف التلجرام","Telegram ID"]')
ON CONFLICT (key) DO NOTHING;

-- Fast lookups for the admin lists.
CREATE INDEX IF NOT EXISTS plans_service_sort_idx ON plans (service_id, sort_order);
CREATE INDEX IF NOT EXISTS products_active_idx ON products (is_active) WHERE archived_at IS NULL;
