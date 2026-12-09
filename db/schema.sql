CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE TABLE IF NOT EXISTS devices (
 id UUID PRIMARY KEY DEFAULT uuid_generate_v4(), device_uid VARCHAR(128) UNIQUE NOT NULL,
 device_name VARCHAR(255), status VARCHAR(32) DEFAULT 'OFFLINE',
 created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP, last_seen_at TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS tcp_sessions (
 id UUID PRIMARY KEY DEFAULT uuid_generate_v4(), socket_id VARCHAR(64) NOT NULL,
 device_uid VARCHAR(128) REFERENCES devices(device_uid) ON DELETE SET NULL,
 remote_ip VARCHAR(64) NOT NULL, remote_port INT NOT NULL,
 connected_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP, disconnected_at TIMESTAMPTZ,
 bytes_received BIGINT DEFAULT 0, bytes_sent BIGINT DEFAULT 0, disconnect_reason VARCHAR(255)
);
CREATE TABLE IF NOT EXISTS raw_tcp_payloads (
 id BIGSERIAL PRIMARY KEY, session_id UUID REFERENCES tcp_sessions(id) ON DELETE CASCADE,
 socket_id VARCHAR(64) NOT NULL, payload_hex TEXT NOT NULL, payload_size_bytes INT NOT NULL,
 is_parsed BOOLEAN DEFAULT FALSE, received_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_tcp_sessions_socket_id ON tcp_sessions(socket_id);
CREATE INDEX IF NOT EXISTS idx_raw_payloads_is_parsed ON raw_tcp_payloads(is_parsed);
CREATE INDEX IF NOT EXISTS idx_raw_payloads_received_at ON raw_tcp_payloads(received_at DESC);
