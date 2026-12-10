-- Parsed BSTPL packets from allowed devices only. One row per packet (normal and alert).
-- Basic fields are typed; the 143 vehicle (CAN) fields are kept as sent, keyed by name, in vehicle_data
-- (conversions are applied when reading, see field_conversions). Nothing is deleted automatically.
--
-- Partitioned by month of received_at (gateway clock), so a month can later be archived or moved to
-- cheaper storage as a whole without row-by-row deletes.

-- An earlier version created device_packets unpartitioned; replace it only while it is still empty.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
             WHERE c.relname='device_packets' AND n.nspname=current_schema() AND c.relkind='r') THEN
    IF EXISTS (SELECT 1 FROM device_packets LIMIT 1) THEN
      RAISE NOTICE 'device_packets already holds rows; left unpartitioned';
    ELSE
      DROP TABLE device_packets;
    END IF;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS device_packets (
 id BIGSERIAL,
 device_id VARCHAR(20) NOT NULL,
 protocol VARCHAR(16) NOT NULL,
 packet_type SMALLINT NOT NULL,          -- 1 normal; 2–9 alerts (see packet_name)
 packet_name VARCHAR(32) NOT NULL,
 session_id UUID,                        -- tcp_sessions.id (no foreign key on a partitioned table)
 received_at TIMESTAMPTZ NOT NULL,       -- when the gateway received the packet
 device_time TIMESTAMPTZ,                -- device date/time converted with DEVICE_TIME_OFFSET_MINUTES (UTC by default)
 device_clock VARCHAR(13),               -- device date/time exactly as sent: "DDMMYY HHMMSS"
 gps_valid BOOLEAN NOT NULL,
 latitude DOUBLE PRECISION,
 longitude DOUBLE PRECISION,
 speed_kmph SMALLINT,
 odometer NUMERIC(12,3),               -- whole on V8.x firmware; decimal (e.g. 54.294) on SC_1_0
 heading SMALLINT,
 satellites SMALLINT,
 gsm_signal SMALLINT,
 box_open BOOLEAN,
 internal_battery_v NUMERIC(6,2),
 main_power BOOLEAN,
 ignition BOOLEAN,
 firmware VARCHAR(16),
 live BOOLEAN,                           -- true for L (live), false for H (history / buffered)
 vehicle_data JSONB,
 raw_frame TEXT NOT NULL,
 PRIMARY KEY (id, received_at)
) PARTITION BY RANGE (received_at);
ALTER TABLE device_packets ADD COLUMN IF NOT EXISTS device_clock VARCHAR(13);
CREATE INDEX IF NOT EXISTS idx_device_packets_device_time ON device_packets(device_id, device_time DESC);
CREATE INDEX IF NOT EXISTS idx_device_packets_device_received ON device_packets(device_id, received_at DESC);
CREATE INDEX IF NOT EXISTS idx_device_packets_received ON device_packets(received_at DESC);

-- Creates monthly partitions device_packets_YYYYMM from the current month through months_ahead.
-- The gateway calls it at startup and daily. A default partition catches anything outside them.
CREATE OR REPLACE FUNCTION ensure_device_packet_partitions(months_ahead INT DEFAULT 2) RETURNS VOID LANGUAGE plpgsql AS $$
DECLARE
  first_month DATE := date_trunc('month', CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date;
  m DATE;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
                 WHERE c.relname='device_packets' AND n.nspname=current_schema() AND c.relkind='p') THEN
    RETURN; -- left unpartitioned (see above)
  END IF;
  FOR i IN 0..months_ahead LOOP
    m := (first_month + make_interval(months => i))::date;
    EXECUTE format('CREATE TABLE IF NOT EXISTS %I PARTITION OF device_packets FOR VALUES FROM (%L) TO (%L)',
      'device_packets_' || to_char(m, 'YYYYMM'), (m::timestamp AT TIME ZONE 'UTC'), ((m + interval '1 month')::timestamp AT TIME ZONE 'UTC'));
  END LOOP;
  EXECUTE 'CREATE TABLE IF NOT EXISTS device_packets_default PARTITION OF device_packets DEFAULT';
END $$;
SELECT ensure_device_packet_partitions(2);

-- Latest packet per device. A packet replaces the row only if it is not older (history packets
-- arriving late never overwrite newer data).
CREATE TABLE IF NOT EXISTS device_live (
 device_id VARCHAR(20) PRIMARY KEY,
 packet_id BIGINT,
 protocol VARCHAR(16) NOT NULL,
 packet_type SMALLINT NOT NULL,
 packet_name VARCHAR(32) NOT NULL,
 session_id UUID,
 received_at TIMESTAMPTZ NOT NULL,
 device_time TIMESTAMPTZ,
 device_clock VARCHAR(13),
 gps_valid BOOLEAN NOT NULL,
 latitude DOUBLE PRECISION,
 longitude DOUBLE PRECISION,
 speed_kmph SMALLINT,
 odometer NUMERIC(12,3),               -- whole on V8.x firmware; decimal (e.g. 54.294) on SC_1_0
 heading SMALLINT,
 satellites SMALLINT,
 gsm_signal SMALLINT,
 box_open BOOLEAN,
 internal_battery_v NUMERIC(6,2),
 main_power BOOLEAN,
 ignition BOOLEAN,
 firmware VARCHAR(16),
 live BOOLEAN,
 vehicle_data JSONB,
 updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
ALTER TABLE device_live ADD COLUMN IF NOT EXISTS device_clock VARCHAR(13);

-- odometer was BIGINT; SC_1_0 firmware sends decimals, so widen it (rewrites the tables once).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='device_packets' AND column_name='odometer' AND data_type='bigint') THEN
    ALTER TABLE device_packets ALTER COLUMN odometer TYPE NUMERIC(12,3);
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='device_live' AND column_name='odometer' AND data_type='bigint') THEN
    ALTER TABLE device_live ALTER COLUMN odometer TYPE NUMERIC(12,3);
  END IF;
END $$;

-- Lets the live backfill (src/backfill.js) read one session's latest raw chunks without scanning the table.
-- On a large raw_tcp_payloads this build blocks inserts while it runs; create it beforehand with
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_raw_payloads_session ON raw_tcp_payloads(session_id, id);
CREATE INDEX IF NOT EXISTS idx_raw_payloads_session ON raw_tcp_payloads(session_id, id);

-- Packets from allowed devices that could not be parsed, so format problems are visible.
CREATE TABLE IF NOT EXISTS packet_parse_errors (
 id BIGSERIAL PRIMARY KEY,
 device_id VARCHAR(20),
 session_id UUID REFERENCES tcp_sessions(id) ON DELETE SET NULL,
 received_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
 error TEXT NOT NULL,
 frame_excerpt TEXT
);
CREATE INDEX IF NOT EXISTS idx_packet_parse_errors_received ON packet_parse_errors(received_at DESC);

-- Conversion rules chosen on the Field conversions page. Fields without a row use the baseline
-- (hex → decimal). Applied when data is read; stored packets keep the raw values.
CREATE TABLE IF NOT EXISTS field_conversions (
 field VARCHAR(64) PRIMARY KEY,
 rule JSONB NOT NULL,
 updated_by VARCHAR(128),
 updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
-- Review decision: accepted (suggestion or own rule), rejected (suggestion rejected, baseline kept),
-- confirmed (official method from the manufacturer). Fields without a row are pending review.
ALTER TABLE field_conversions ADD COLUMN IF NOT EXISTS status VARCHAR(16) NOT NULL DEFAULT 'accepted';
