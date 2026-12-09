-- Device allowlist: only these device IDs (BSTPL "Vehicle ID" / AIS-140 IMEI) are stored in enforce mode.
CREATE TABLE IF NOT EXISTS allowed_devices (
 device_id VARCHAR(20) PRIMARY KEY CHECK (device_id ~ '^[A-Z0-9]{1,20}$'),
 label VARCHAR(64),
 enabled BOOLEAN NOT NULL DEFAULT TRUE,
 created_by VARCHAR(128),
 created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
 updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
 last_seen_at TIMESTAMPTZ
);
-- Every device ID parsed from incoming data, allowed or not (aggregated by the gateway).
CREATE TABLE IF NOT EXISTS detected_devices (
 device_id VARCHAR(20) PRIMARY KEY,
 protocol VARCHAR(16),
 first_seen_at TIMESTAMPTZ NOT NULL,
 last_seen_at TIMESTAMPTZ NOT NULL,
 connections BIGINT NOT NULL DEFAULT 0,
 bytes_received BIGINT NOT NULL DEFAULT 0,
 last_ip VARCHAR(64),
 last_access VARCHAR(16)
);
CREATE INDEX IF NOT EXISTS idx_detected_devices_last_seen ON detected_devices(last_seen_at DESC);
-- Customers and the device-to-customer mapping. The mapping is independent of the allowlist:
-- it does not grant or remove access, and survives removal of a device from the allowlist.
CREATE TABLE IF NOT EXISTS customers (
 id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
 code VARCHAR(32) UNIQUE NOT NULL,
 name VARCHAR(128) NOT NULL,
 created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS device_customers (
 device_id VARCHAR(20) PRIMARY KEY CHECK (device_id ~ '^[A-Z0-9]{1,20}$'),
 customer_id UUID NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
 assigned_by VARCHAR(128),
 assigned_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_device_customers_customer ON device_customers(customer_id);
CREATE TABLE IF NOT EXISTS gateway_settings (
 key VARCHAR(64) PRIMARY KEY,
 value TEXT NOT NULL,
 updated_by VARCHAR(128),
 updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
-- Start in monitor mode so existing devices keep flowing until the allowlist is filled.
INSERT INTO gateway_settings (key, value) VALUES ('access_mode', 'monitor') ON CONFLICT (key) DO NOTHING;
ALTER TABLE tcp_sessions ADD COLUMN IF NOT EXISTS device_id VARCHAR(20);
CREATE INDEX IF NOT EXISTS idx_tcp_sessions_device_id ON tcp_sessions(device_id);
