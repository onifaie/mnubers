-- Phase 4: integration secrets entered from the dashboard, manual provisioning tasks, user moderation.

-- Keys the owner types in the dashboard (Telegram bot token, Salla secrets...). Encrypted, never returned.
CREATE TABLE integration_secrets (
  key          text PRIMARY KEY CHECK (key ~ '^[a-z0-9_.]+$'),
  ciphertext   bytea NOT NULL,
  key_id       text NOT NULL,
  hint         text,                               -- last 4 characters, to recognise which key is set
  updated_by   uuid REFERENCES admin_users(id),
  updated_at   timestamptz NOT NULL DEFAULT now()
);

-- Manual work for platforms without an API: shown to admins, completed by hand.
ALTER TABLE integration_tasks
  ADD COLUMN service_id uuid REFERENCES services(id),
  ADD COLUMN account_id uuid REFERENCES platform_accounts(id),
  ADD COLUMN manual boolean NOT NULL DEFAULT false,
  ADD COLUMN completed_by uuid REFERENCES admin_users(id),
  ADD COLUMN completed_at timestamptz,
  ADD COLUMN note text;
CREATE INDEX integration_tasks_manual_idx ON integration_tasks (service_id, status) WHERE manual;

ALTER TABLE users
  ADD COLUMN blocked_reason text,
  ADD COLUMN bot_blocked_at timestamptz;         -- user blocked the bot: messages cannot be delivered

CREATE INDEX users_name_idx ON users (lower(coalesce(first_name,'') || ' ' || coalesce(last_name,'')));
CREATE INDEX platform_accounts_service_status_idx ON platform_accounts (service_id, status);

-- Support staff may look up users; only managers act on accounts.
UPDATE admin_roles SET permissions = permissions || ARRAY['users.read','users.write','accounts.read','accounts.write','tasks.read','tasks.write','settings.read']
  WHERE code = 'manager' AND NOT permissions @> ARRAY['users.read'];
UPDATE admin_roles SET permissions = permissions || ARRAY['users.read','accounts.read','tasks.read']
  WHERE code IN ('support','viewer') AND NOT permissions @> ARRAY['users.read'];
