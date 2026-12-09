CREATE TABLE IF NOT EXISTS console_users (
 id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
 username VARCHAR(128) UNIQUE NOT NULL,
 password_hash TEXT NOT NULL,
 enabled BOOLEAN NOT NULL DEFAULT TRUE,
 created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
 password_changed_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
 last_login_at TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS console_sessions (
 token_hash VARCHAR(64) PRIMARY KEY,
 user_id UUID NOT NULL REFERENCES console_users(id) ON DELETE CASCADE,
 created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
 expires_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_console_sessions_expiry ON console_sessions(expires_at);
CREATE INDEX IF NOT EXISTS idx_console_sessions_user ON console_sessions(user_id);
ALTER TABLE console_users ADD COLUMN IF NOT EXISTS role VARCHAR(16) NOT NULL DEFAULT 'user' CHECK (role IN ('admin','user'));
-- Preserve the original administrator when upgrading existing deployments.
UPDATE console_users SET role='admin' WHERE username='admin' AND role<>'admin';
