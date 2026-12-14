-- =====================================================================
-- Central Subscription Management System — PostgreSQL 16 schema
-- Phase 2 deliverable. Draft v1 (2026-12-13).
-- Rules:
--   * Stable ids (uuid) and stable codes; display names are editable data.
--   * Nothing is hard-deleted that history depends on: archived_at instead.
--   * Money is numeric(12,2) with an explicit currency. Times are timestamptz (UTC).
--   * Secrets/passwords are stored only encrypted (envelope encryption, key_id).
-- =====================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;   -- gen_random_uuid()
CREATE EXTENSION IF NOT EXISTS citext;

-- ---------- Enums ----------
CREATE TYPE service_type          AS ENUM ('telegram', 'analytical_platform');
CREATE TYPE duration_unit         AS ENUM ('day', 'month', 'year');
CREATE TYPE user_status           AS ENUM ('active', 'blocked');
CREATE TYPE subscription_status   AS ENUM ('pending', 'active', 'suspended', 'expired', 'cancelled', 'refunded');
CREATE TYPE actor_type            AS ENUM ('system', 'admin', 'webhook', 'user');
CREATE TYPE purchase_status       AS ENUM ('created', 'redirected', 'linked', 'consumed', 'expired', 'cancelled');
CREATE TYPE order_processing      AS ENUM ('received', 'verified', 'activated', 'rejected', 'needs_review', 'refunded');
CREATE TYPE order_link_method     AS ENUM ('purchase_code', 'verified_phone', 'order_claim', 'admin');
CREATE TYPE account_status        AS ENUM ('provisioning', 'active', 'disabled', 'failed', 'manual_pending');
CREATE TYPE tg_chat_type          AS ENUM ('group', 'supergroup', 'channel');
CREATE TYPE membership_status     AS ENUM ('invited', 'join_requested', 'member', 'removed', 'left');
CREATE TYPE tx_type               AS ENUM ('payment', 'refund', 'partial_refund', 'chargeback');
CREATE TYPE webhook_status        AS ENUM ('received', 'rejected', 'processed', 'failed', 'ignored');
CREATE TYPE notify_status         AS ENUM ('queued', 'sent', 'failed', 'skipped');
CREATE TYPE task_status           AS ENUM ('queued', 'running', 'done', 'failed', 'dead');

-- ---------- 1. users (customers, identified by Telegram User ID) ----------
CREATE TABLE users (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  telegram_user_id  bigint NOT NULL UNIQUE,            -- the stable identity, never the username
  telegram_username text,
  first_name        text,
  last_name         text,
  language_code     text,
  phone_e164        text,                              -- only from Telegram "share contact" (own number)
  phone_verified_at timestamptz,
  email             citext,
  status            user_status NOT NULL DEFAULT 'active',
  registered_at     timestamptz NOT NULL DEFAULT now(),
  last_seen_at      timestamptz,
  updated_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX users_username_idx ON users (lower(telegram_username));
CREATE INDEX users_phone_idx    ON users (phone_e164);
CREATE INDEX users_email_idx    ON users (email);

-- ---------- 2. services (every sellable service: TG groups and platforms) ----------
CREATE TABLE services (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code          text NOT NULL UNIQUE CHECK (code ~ '^[a-z0-9_]+$'),  -- stable: 'platform_1', 'tg_vip'
  type          service_type NOT NULL,
  display_name  text NOT NULL,                       -- editable by admin, shown to customers
  description   text,
  is_visible    boolean NOT NULL DEFAULT true,       -- shown in the bot
  sort_order    int NOT NULL DEFAULT 0,
  archived_at   timestamptz,                         -- hidden, history kept
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

-- ---------- 3. analytical_platforms (1:1 extension of a service) ----------
CREATE TABLE analytical_platforms (
  service_id     uuid PRIMARY KEY REFERENCES services(id) ON DELETE RESTRICT,
  adapter_key    text NOT NULL UNIQUE,               -- which code adapter talks to it: 'platform_1'
  internal_name  text NOT NULL,
  logo_path      text,
  website_url    text,
  login_url      text,
  username_rule  text NOT NULL DEFAULT 'tg{telegram_user_id}', -- template for generated usernames
  is_enabled     boolean NOT NULL DEFAULT true,      -- kill switch for provisioning
  updated_at     timestamptz NOT NULL DEFAULT now()
);

-- ---------- 4. platform_api_connections (per-platform integration settings) ----------
CREATE TABLE platform_api_connections (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  service_id         uuid NOT NULL UNIQUE REFERENCES analytical_platforms(service_id),
  base_url           text,
  auth_type          text NOT NULL DEFAULT 'api_key' CHECK (auth_type IN ('api_key','hmac','oauth2','basic','none')),
  secret_ciphertext  bytea,                          -- encrypted; never returned to the frontend
  secret_key_id      text,
  capabilities       jsonb NOT NULL DEFAULT '{}'::jsonb, -- {"create":true,"extend":false,"disable":true,...}
  mode               text NOT NULL DEFAULT 'manual' CHECK (mode IN ('api','manual')),
  last_health_at     timestamptz,
  last_health_ok     boolean,
  updated_at         timestamptz NOT NULL DEFAULT now()
);

-- ---------- 5. plans (per service; never hard-coded) ----------
CREATE TABLE plans (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  service_id      uuid NOT NULL REFERENCES services(id),
  name            text NOT NULL,
  description     text,
  duration_value  int NOT NULL CHECK (duration_value > 0),
  duration_unit   duration_unit NOT NULL,
  price           numeric(12,2) NOT NULL CHECK (price >= 0),
  currency        char(3) NOT NULL DEFAULT 'SAR',
  max_users       int CHECK (max_users > 0),
  is_active       boolean NOT NULL DEFAULT true,
  sort_order      int NOT NULL DEFAULT 0,
  archived_at     timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, service_id)                            -- lets other tables enforce plan belongs to service
);
CREATE INDEX plans_service_idx ON plans (service_id) WHERE archived_at IS NULL;

-- ---------- 6. products (Salla products/variants we recognise) ----------
CREATE TABLE products (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  salla_product_id  bigint NOT NULL,
  salla_variant_id  bigint,                          -- NULL = product without variants
  salla_url         text,
  name_snapshot     text,
  kind              text NOT NULL CHECK (kind IN ('single','bundle')),
  expected_price    numeric(12,2) NOT NULL,          -- unit price before coupon, as configured in Salla
  currency          char(3) NOT NULL DEFAULT 'SAR',
  price_includes_vat boolean NOT NULL DEFAULT true,
  allow_coupons     boolean NOT NULL DEFAULT false,
  min_paid_amount   numeric(12,2),                   -- floor after discounts; NULL = no coupon floor
  is_active         boolean NOT NULL DEFAULT true,
  archived_at       timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX products_salla_uq ON products (salla_product_id, coalesce(salla_variant_id, 0));

-- ---------- 7. product_service_mappings (single product -> one service+plan) ----------
CREATE TABLE product_service_mappings (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id  uuid NOT NULL UNIQUE REFERENCES products(id),
  service_id  uuid NOT NULL REFERENCES services(id),
  plan_id     uuid NOT NULL,
  FOREIGN KEY (plan_id, service_id) REFERENCES plans(id, service_id)
);

-- ---------- 8. bundle_products / 9. bundle_items ----------
CREATE TABLE bundle_products (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id   uuid NOT NULL UNIQUE REFERENCES products(id),
  name         text NOT NULL,
  description  text,
  is_active    boolean NOT NULL DEFAULT true,
  sort_order   int NOT NULL DEFAULT 0,
  archived_at  timestamptz
);
CREATE TABLE bundle_items (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bundle_id               uuid NOT NULL REFERENCES bundle_products(id),
  service_id              uuid NOT NULL REFERENCES services(id),
  plan_id                 uuid NOT NULL,
  override_duration_value int CHECK (override_duration_value > 0),   -- different durations per item
  override_duration_unit  duration_unit,
  UNIQUE (bundle_id, service_id),
  FOREIGN KEY (plan_id, service_id) REFERENCES plans(id, service_id),
  CHECK ((override_duration_value IS NULL) = (override_duration_unit IS NULL))
);

-- ---------- 10. purchase_sessions (bot -> Salla correlation) ----------
CREATE TABLE purchase_sessions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         uuid NOT NULL REFERENCES users(id),
  product_id      uuid NOT NULL REFERENCES products(id),
  service_id      uuid REFERENCES services(id),      -- NULL for bundles
  plan_id         uuid REFERENCES plans(id),
  bundle_id       uuid REFERENCES bundle_products(id),
  purchase_code   text NOT NULL UNIQUE,              -- short code the customer carries into Salla, e.g. 'K7Q-9XM2'
  token_hash      bytea NOT NULL UNIQUE,             -- sha256 of the long random token (deep links)
  status          purchase_status NOT NULL DEFAULT 'created',
  expires_at      timestamptz NOT NULL,
  salla_order_id  bigint,                            -- filled once linked
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CHECK ((service_id IS NOT NULL AND plan_id IS NOT NULL) OR bundle_id IS NOT NULL)
);
CREATE INDEX purchase_sessions_user_idx ON purchase_sessions (user_id, status);

-- ---------- 11. salla_orders ----------
CREATE TABLE salla_orders (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  salla_order_id       bigint NOT NULL UNIQUE,       -- idempotency anchor for activation
  reference_id         text,                         -- order number the customer sees
  user_id              uuid REFERENCES users(id),
  purchase_session_id  uuid UNIQUE REFERENCES purchase_sessions(id),
  link_method          order_link_method,
  salla_status_slug    text,
  payment_method       text,
  currency             char(3),
  subtotal             numeric(12,2),
  discount_total       numeric(12,2),
  tax_total            numeric(12,2),
  grand_total          numeric(12,2),
  coupon_code          text,
  customer_snapshot    jsonb,                        -- name/mobile/email as Salla returned them
  api_snapshot         jsonb,                        -- order as fetched from Salla API (source of truth)
  processing           order_processing NOT NULL DEFAULT 'received',
  rejection_reason     text,
  verified_at          timestamptz,
  activated_at         timestamptz,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX salla_orders_user_idx       ON salla_orders (user_id);
CREATE INDEX salla_orders_reference_idx  ON salla_orders (reference_id);
CREATE INDEX salla_orders_processing_idx ON salla_orders (processing) WHERE processing IN ('needs_review','received');

-- ---------- 12. salla_order_items (one per line; drives activation) ----------
CREATE TABLE salla_order_items (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id         uuid NOT NULL REFERENCES salla_orders(id),
  salla_item_id    bigint,
  salla_product_id bigint NOT NULL,
  salla_variant_id bigint,
  product_id       uuid REFERENCES products(id),     -- NULL = unknown product -> review
  quantity         int NOT NULL DEFAULT 1,
  unit_price       numeric(12,2),
  discount         numeric(12,2),
  tax              numeric(12,2),
  line_total       numeric(12,2),
  options          jsonb,                            -- customer-entered options (purchase code)
  match_result     text,                             -- 'ok' | 'price_mismatch' | 'unknown_product' ...
  UNIQUE (order_id, salla_item_id)
);

-- ---------- 13. payment_transactions ----------
CREATE TABLE payment_transactions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id      uuid NOT NULL REFERENCES salla_orders(id),
  type          tx_type NOT NULL,
  amount        numeric(12,2) NOT NULL,
  currency      char(3) NOT NULL,
  external_ref  text,
  occurred_at   timestamptz NOT NULL DEFAULT now(),
  raw           jsonb,
  UNIQUE (order_id, type, external_ref)
);

-- ---------- 14. subscriptions (one row per user × service; independent per service) ----------
CREATE TABLE subscriptions (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id                  uuid NOT NULL REFERENCES users(id),
  service_id               uuid NOT NULL REFERENCES services(id),
  plan_id                  uuid NOT NULL REFERENCES plans(id),   -- latest plan bought
  first_order_id           uuid REFERENCES salla_orders(id),
  bundle_id                uuid REFERENCES bundle_products(id),
  status                   subscription_status NOT NULL DEFAULT 'pending',
  starts_at                timestamptz,
  ends_at                  timestamptz,
  suspended_at             timestamptz,
  frozen_remaining         interval,                 -- days/time left, captured at suspension
  plan_name_snapshot       text NOT NULL,
  version                  int NOT NULL DEFAULT 0,   -- optimistic locking
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now(),
  CHECK (status <> 'suspended' OR (suspended_at IS NOT NULL AND frozen_remaining IS NOT NULL)),
  CHECK (ends_at IS NULL OR starts_at IS NULL OR ends_at > starts_at)
);
-- at most one live entitlement per user per service; renewals extend it, history stays in periods/events
CREATE UNIQUE INDEX subscriptions_live_uq ON subscriptions (user_id, service_id)
  WHERE status IN ('pending','active','suspended');
CREATE INDEX subscriptions_expiry_idx ON subscriptions (ends_at) WHERE status = 'active';
CREATE INDEX subscriptions_service_status_idx ON subscriptions (service_id, status);

-- ---------- 15. subscription_periods (each paid order adds one period; never deleted) ----------
CREATE TABLE subscription_periods (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subscription_id   uuid NOT NULL REFERENCES subscriptions(id),
  order_id          uuid REFERENCES salla_orders(id),       -- NULL for admin grants
  order_item_id     uuid REFERENCES salla_order_items(id),
  plan_id           uuid NOT NULL REFERENCES plans(id),
  plan_name_snapshot text NOT NULL,
  price_snapshot    numeric(12,2),
  duration_value    int NOT NULL,
  duration_unit     duration_unit NOT NULL,
  applied_from      timestamptz,                    -- ends_at before this period (or activation time)
  applied_to        timestamptz,                    -- ends_at after this period
  kind              text NOT NULL CHECK (kind IN ('new','renewal','admin_grant','reactivation')),
  revoked_at        timestamptz,                    -- refunds
  created_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (order_item_id, subscription_id)          -- same order line can never extend twice
);

-- ---------- 16. subscription_events (full state history, incl. suspend/resume with admin + reason) ----------
CREATE TABLE subscription_events (
  id               bigserial PRIMARY KEY,
  subscription_id  uuid NOT NULL REFERENCES subscriptions(id),
  event            text NOT NULL,       -- created|activated|renewed|suspended|resumed|expired|cancelled|refunded|ends_at_adjusted
  from_status      subscription_status,
  to_status        subscription_status,
  old_ends_at      timestamptz,
  new_ends_at      timestamptz,
  frozen_remaining interval,
  actor            actor_type NOT NULL,
  admin_user_id    uuid,                -- FK added below
  reason           text,
  order_id         uuid REFERENCES salla_orders(id),
  meta             jsonb,
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX subscription_events_sub_idx ON subscription_events (subscription_id, created_at);

-- ---------- 17. platform_accounts (login per user per platform; isolated) ----------
CREATE TABLE platform_accounts (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id               uuid NOT NULL REFERENCES users(id),
  service_id            uuid NOT NULL REFERENCES analytical_platforms(service_id),
  external_account_id   text,                         -- id inside the platform
  username              text NOT NULL,
  status                account_status NOT NULL DEFAULT 'provisioning',
  must_change_password  boolean NOT NULL DEFAULT true,
  access_until          timestamptz,                  -- what we last told the platform
  last_error            text,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, service_id),
  UNIQUE (service_id, username),
  UNIQUE (service_id, external_account_id)
);

-- ---------- 18. platform_account_credentials (temporary, encrypted, self-expiring) ----------
CREATE TABLE platform_account_credentials (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id          uuid NOT NULL REFERENCES platform_accounts(id),
  password_ciphertext bytea,                          -- AES-256-GCM, set to NULL once purged
  key_id              text NOT NULL,
  expires_at          timestamptz NOT NULL,           -- e.g. 24h
  delivered_at        timestamptz,
  reveal_count        int NOT NULL DEFAULT 0,
  purged_at           timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX platform_credentials_purge_idx ON platform_account_credentials (expires_at) WHERE purged_at IS NULL;

-- ---------- 19. telegram_groups (chats a Telegram service grants) ----------
CREATE TABLE telegram_groups (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  service_id    uuid NOT NULL REFERENCES services(id),   -- one service may grant several chats
  chat_id       bigint NOT NULL UNIQUE,
  chat_type     tg_chat_type NOT NULL,
  title         text,
  bot_is_admin  boolean NOT NULL DEFAULT false,
  bot_rights_ok boolean NOT NULL DEFAULT false,          -- can_invite_users + can_restrict_members
  is_active     boolean NOT NULL DEFAULT true,
  archived_at   timestamptz,
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX telegram_groups_service_idx ON telegram_groups (service_id);

-- ---------- 20. telegram_memberships ----------
CREATE TABLE telegram_memberships (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id            uuid NOT NULL REFERENCES users(id),
  telegram_group_id  uuid NOT NULL REFERENCES telegram_groups(id),
  subscription_id    uuid REFERENCES subscriptions(id),
  status             membership_status NOT NULL DEFAULT 'invited',
  joined_at          timestamptz,
  removed_at         timestamptz,
  removal_reason     text,
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, telegram_group_id)
);

-- ---------- 21. invitation_links ----------
CREATE TABLE invitation_links (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  telegram_group_id    uuid NOT NULL REFERENCES telegram_groups(id),
  user_id              uuid NOT NULL REFERENCES users(id),
  subscription_id      uuid REFERENCES subscriptions(id),
  invite_link          text NOT NULL UNIQUE,
  creates_join_request boolean NOT NULL DEFAULT true,     -- bot approves only the right Telegram user
  member_limit         int,
  expires_at           timestamptz,
  used_at              timestamptz,
  revoked_at           timestamptz,
  created_at           timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX invitation_links_user_idx ON invitation_links (user_id, telegram_group_id) WHERE revoked_at IS NULL;

-- ---------- 22. notification_templates (admin-editable timing and text) ----------
CREATE TABLE notification_templates (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  stage        text NOT NULL UNIQUE,      -- 'before_3d' | 'before_1d' | 'on_expiry' | 'expired' | 'suspended' | 'resumed' | 'activated'
  offset_days  int,                       -- 3, 1, 0 for reminders; NULL for event messages
  body         text NOT NULL,             -- placeholders: {service_name} {plan_name} {ends_at} {days_left}
  is_enabled   boolean NOT NULL DEFAULT true,
  updated_at   timestamptz NOT NULL DEFAULT now()
);

-- ---------- 23. notification_logs (dedupe: one per subscription × stage × period end) ----------
CREATE TABLE notification_logs (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id            uuid NOT NULL REFERENCES users(id),
  subscription_id    uuid REFERENCES subscriptions(id),
  stage              text NOT NULL,
  period_ends_at     timestamptz,                -- after a renewal the same stage may fire again
  status             notify_status NOT NULL DEFAULT 'queued',
  telegram_message_id bigint,
  error              text,
  created_at         timestamptz NOT NULL DEFAULT now(),
  sent_at            timestamptz
);
CREATE UNIQUE INDEX notification_dedupe_uq ON notification_logs (subscription_id, stage, period_ends_at)
  WHERE subscription_id IS NOT NULL;

-- ---------- 24. webhook_events (raw inbox, Salla + Telegram) ----------
CREATE TABLE webhook_events (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source           text NOT NULL CHECK (source IN ('salla','telegram')),
  event            text NOT NULL,
  dedupe_key       text NOT NULL,              -- sha256(body) for Salla; update_id for Telegram
  signature_valid  boolean NOT NULL,
  headers          jsonb,
  payload          jsonb NOT NULL,
  status           webhook_status NOT NULL DEFAULT 'received',
  attempts         int NOT NULL DEFAULT 0,
  error            text,
  received_at      timestamptz NOT NULL DEFAULT now(),
  processed_at     timestamptz,
  UNIQUE (source, dedupe_key)
);
CREATE INDEX webhook_events_pending_idx ON webhook_events (status, received_at) WHERE status IN ('received','failed');

-- ---------- 25. integration_tasks (outbox for platform/Telegram calls with retries) ----------
CREATE TABLE integration_tasks (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind             text NOT NULL,             -- 'platform.create' | 'platform.extend' | 'platform.disable' | 'tg.kick' ...
  idempotency_key  text NOT NULL UNIQUE,      -- e.g. 'platform.extend:<period_id>'
  subscription_id  uuid REFERENCES subscriptions(id),
  payload          jsonb NOT NULL,
  status           task_status NOT NULL DEFAULT 'queued',
  attempts         int NOT NULL DEFAULT 0,
  next_run_at      timestamptz NOT NULL DEFAULT now(),
  last_error       text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX integration_tasks_due_idx ON integration_tasks (next_run_at) WHERE status IN ('queued','failed');

-- ---------- 26. admin_roles / 27. admin_users ----------
CREATE TABLE admin_roles (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code         text NOT NULL UNIQUE,           -- 'owner' | 'manager' | 'support' | 'viewer'
  name         text NOT NULL,
  permissions  text[] NOT NULL DEFAULT '{}',   -- 'plans.write', 'subscriptions.suspend', 'credentials.reveal' ...
  -- optional per-platform isolation: NULL = all services
  service_scope uuid[]
);
CREATE TABLE admin_users (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email           citext NOT NULL UNIQUE,
  name            text NOT NULL,
  password_hash   text NOT NULL,               -- argon2id
  totp_secret_ciphertext bytea,                -- 2FA
  role_id         uuid NOT NULL REFERENCES admin_roles(id),
  is_active       boolean NOT NULL DEFAULT true,
  last_login_at   timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE subscription_events
  ADD CONSTRAINT subscription_events_admin_fk FOREIGN KEY (admin_user_id) REFERENCES admin_users(id);

-- ---------- 28. audit_logs (append-only) ----------
CREATE TABLE audit_logs (
  id            bigserial PRIMARY KEY,
  actor         actor_type NOT NULL,
  admin_user_id uuid REFERENCES admin_users(id),
  action        text NOT NULL,                 -- 'platform.rename', 'plan.update', 'subscription.suspend' ...
  entity_type   text NOT NULL,
  entity_id     text,
  before        jsonb,
  after         jsonb,
  ip            inet,
  user_agent    text,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_logs_entity_idx ON audit_logs (entity_type, entity_id, created_at);
CREATE INDEX audit_logs_admin_idx  ON audit_logs (admin_user_id, created_at);
CREATE FUNCTION audit_logs_no_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'audit_logs is append-only'; END $$;
CREATE TRIGGER audit_logs_append_only BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION audit_logs_no_change();

-- ---------- 29. system_settings ----------
CREATE TABLE system_settings (
  key         text PRIMARY KEY,                -- 'salla.paid_status_slugs', 'purchase.session_ttl_minutes' ...
  value       jsonb NOT NULL,
  updated_by  uuid REFERENCES admin_users(id),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- ---------- Seed: the two platforms exist from day one, names editable ----------
INSERT INTO services (code, type, display_name, sort_order) VALUES
  ('platform_1', 'analytical_platform', 'المنصة التحليلية الأولى', 1),
  ('platform_2', 'analytical_platform', 'المنصة التحليلية الثانية', 2);
INSERT INTO analytical_platforms (service_id, adapter_key, internal_name)
  SELECT id, code, code FROM services WHERE code IN ('platform_1','platform_2');
INSERT INTO platform_api_connections (service_id)
  SELECT service_id FROM analytical_platforms;
INSERT INTO notification_templates (stage, offset_days, body) VALUES
  ('before_3d', 3, 'مرحباً بك. نود تذكيرك بأن اشتراكك في {service_name} ({plan_name}) سينتهي بعد {days_left} أيام، في {ends_at}. يمكنك تجديد اشتراكك الآن لضمان استمرار الخدمة.'),
  ('before_1d', 1, 'تذكير: اشتراكك في {service_name} ينتهي غداً ({ends_at}).'),
  ('on_expiry', 0, 'ينتهي اشتراكك في {service_name} اليوم.');
UPDATE notification_templates SET is_enabled = false WHERE stage IN ('before_1d','on_expiry');
INSERT INTO system_settings (key, value) VALUES
  ('purchase.session_ttl_minutes', '120'),
  ('salla.paid_status_slugs', '["completed"]'),         -- to confirm with the store in phase 6
  ('credentials.ttl_hours', '24'),
  ('renewal.policy', '{"active":"extend_from_end","expired":"start_from_payment","suspended":"add_to_frozen"}');
