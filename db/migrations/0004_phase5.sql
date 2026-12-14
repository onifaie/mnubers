-- Phase 5: Telegram bot.

INSERT INTO system_settings (key, value) VALUES
  ('app.public_url', 'null'),
  ('support.contact', '"راسلنا هنا وسيرد عليك فريق الدعم"')
ON CONFLICT (key) DO NOTHING;

-- Every bot update is stored once (dedupe on update_id) in webhook_events (source='telegram').
CREATE INDEX IF NOT EXISTS purchase_sessions_open_idx ON purchase_sessions (user_id, product_id) WHERE status IN ('created','redirected');
CREATE INDEX IF NOT EXISTS telegram_memberships_sub_idx ON telegram_memberships (subscription_id);
