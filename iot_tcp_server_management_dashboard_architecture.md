# IoT TCP Gateway & Connection Management Console

> Deployed implementation update: all gateway data, console users, and login sessions use remote PostgreSQL at **10.20.1.111**, database **OX2**, schema **iot_tcp_gateway**. Accounts are in `console_users` with salted scrypt password hashes; sessions are in `console_sessions` with hashed tokens and eight-hour expiry. Administrator passwords are not stored in the runtime environment. See README.md for the current setup and password reset procedure. The original illustrative implementation below predates these changes.

**Domain:** `iot.olectra.com`  
**TCP Port:** `9000`  
**Target Concurrency:** $\ge 100$ concurrent persistent connections (designed up to 10,000+)  
**Database:** PostgreSQL connection pool  
**Management UI:** Web-based connection dashboard (inspired by EMQX Broker Console)

---

## 1. System Architecture Overview

```
                      +------------------------------------------+
                      |         Reverse Proxy (Nginx)            |
                      |  - Port 443 -> Web Dashboard & API       |
                      |  - Port 9000 (Stream / TCP passthrough)  |
                      +--------------------+---------------------+
                                           |
             +-----------------------------+-----------------------------+
             |                                                           |
             v [TCP: Port 9000]                                          v [HTTP/WS: Port 3000]
+------------------------------------+                      +------------------------------------+
|         Node.js / Go Server        |                      |         Web Admin Console          |
|------------------------------------|                      |------------------------------------|
| - Non-blocking TCP Socket Listener | <--- IPC / WS State  | - Active Socket Table              |
| - Connection Registry (In-Memory)  |                      | - Live Bandwidth / Packet Counter  |
| - Raw Buffer Ingestion             |                      | - Disconnect Client Actions        |
| - PostgreSQL Pool (`pg` / `pgx`)   |                      | - Auth & Session Management        |
+-----------------+------------------+                      +------------------------------------+
                  |
                  v [Pool Connection]
+------------------------------------+
|        PostgreSQL Database         |
|------------------------------------|
| - `devices`                        |
| - `tcp_sessions`                   |
| - `raw_payload_logs`               |
+------------------------------------+
```

---

## 2. Recommended Tech Stack

| Layer | Recommended Choice | Rationale |
| :--- | :--- | :--- |
| **TCP Engine** | Node.js (`net` module) or Go (`net.Listen`) | Event-driven I/O handles 100+ to 10k+ concurrent sockets effortlessly. Node.js with Fastify/Socket.IO provides unified dashboard support. |
| **Database Pool** | PostgreSQL (`node-postgres` `Pool` or Go `pgxpool`) | Connection pooling prevents socket exhaustion when handling database logging under burst writes. |
| **Web Dashboard** | React / Vue / Tailwind + WebSockets | Provides real-time EMQX-like connection tables, disconnect actions, payload logs, and metric cards. |
| **Reverse Proxy / SSL**| Nginx (HTTP + TCP `stream` module) + Let's Encrypt | Terminates SSL for the dashboard and manages raw TCP stream forwarding on port 9000. |

---

## 3. Database Schema (`schema.sql`)

Run this migration on PostgreSQL to handle device registry, session history, and raw payload capture:

```sql
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- Track known IoT devices
CREATE TABLE IF NOT EXISTS devices (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    device_uid VARCHAR(128) UNIQUE NOT NULL,
    device_name VARCHAR(255),
    status VARCHAR(32) DEFAULT 'OFFLINE',
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    last_seen_at TIMESTAMP WITH TIME ZONE
);

-- Track TCP connection events
CREATE TABLE IF NOT EXISTS tcp_sessions (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    socket_id VARCHAR(64) NOT NULL,
    device_uid VARCHAR(128) REFERENCES devices(device_uid) ON DELETE SET NULL,
    remote_ip VARCHAR(64) NOT NULL,
    remote_port INT NOT NULL,
    connected_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    disconnected_at TIMESTAMP WITH TIME ZONE,
    bytes_received BIGINT DEFAULT 0,
    bytes_sent BIGINT DEFAULT 0,
    disconnect_reason VARCHAR(255)
);

-- Ingestion buffer: raw storage before parsing logic is implemented
CREATE TABLE IF NOT EXISTS raw_tcp_payloads (
    id BIGSERIAL PRIMARY KEY,
    session_id UUID REFERENCES tcp_sessions(id) ON DELETE CASCADE,
    socket_id VARCHAR(64) NOT NULL,
    payload_hex TEXT NOT NULL,
    payload_size_bytes INT NOT NULL,
    is_parsed BOOLEAN DEFAULT FALSE,
    received_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX idx_tcp_sessions_socket_id ON tcp_sessions(socket_id);
CREATE INDEX idx_raw_payloads_is_parsed ON raw_tcp_payloads(is_parsed);
```

---

## 4. Unified Server Implementation (`server.js`)

This single service runs:
1. Raw TCP Server on `0.0.0.0:9000` (concurrency-safe, tracks sessions).
2. PostgreSQL connection pool with transaction logging.
3. Express + WebSocket dashboard on `0.0.0.0:3000` with an EMQX-style interface.

```javascript
const net = require('net');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');
const { Pool } = require('pg');
const { v4: uuidv4 } = require('uuid');

// 1. PostgreSQL Connection Pool
const pool = new Pool({
  host: process.env.PGHOST || 'localhost',
  port: parseInt(process.env.PGPORT || '5432', 10),
  database: process.env.PGDATABASE || 'olectra_iot',
  user: process.env.PGUSER || 'postgres',
  password: process.env.PGPASSWORD || 'postgres_password',
  max: 20, // Pool size for active DB connections
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 2000,
});

// In-memory Connection Registry (for EMQX-like Web Dashboard)
const activeConnections = new Map();

// 2. TCP Server (Port 9000)
const TCP_PORT = process.env.TCP_PORT || 9000;
const tcpServer = net.createServer({ keepAlive: true });

tcpServer.on('connection', async (socket) => {
  const socketId = uuidv4();
  const remoteIp = socket.remoteAddress;
  const remotePort = socket.remotePort;

  socket.setKeepAlive(true, 30000); // 30s TCP keep-alive
  socket.setNoDelay(true); // Disable Nagle's algorithm for low-latency packets

  let dbSessionId = null;

  // Persist session to PostgreSQL
  try {
    const res = await pool.query(
      `INSERT INTO tcp_sessions (socket_id, remote_ip, remote_port)
       VALUES ($1, $2, $3) RETURNING id`,
      [socketId, remoteIp, remotePort]
    );
    dbSessionId = res.rows[0].id;
  } catch (err) {
    console.error(`[DB Error] Session log failed for ${socketId}:`, err.message);
  }

  // Registry record for the UI
  const sessionInfo = {
    socketId,
    dbSessionId,
    ip: remoteIp,
    port: remotePort,
    connectedAt: new Date(),
    bytesIn: 0,
    bytesOut: 0,
    lastActivity: new Date(),
    socketRef: socket
  };
  activeConnections.set(socketId, sessionInfo);
  broadcastDashboardStats();

  // Packet ingestion
  socket.on('data', async (chunk) => {
    sessionInfo.bytesIn += chunk.length;
    sessionInfo.lastActivity = new Date();

    const hexData = chunk.toString('hex');

    // Store raw payload (parsing will be attached here later)
    try {
      await pool.query(
        `INSERT INTO raw_tcp_payloads (session_id, socket_id, payload_hex, payload_size_bytes)
         VALUES ($1, $2, $3, $4)`,
        [dbSessionId, socketId, hexData, chunk.length]
      );
    } catch (err) {
      console.error(`[DB Error] Payload write error:`, err.message);
    }

    broadcastDashboardStats();
  });

  socket.on('close', async () => {
    activeConnections.delete(socketId);
    if (dbSessionId) {
      await pool.query(
        `UPDATE tcp_sessions 
         SET disconnected_at = CURRENT_TIMESTAMP, bytes_received = $1, bytes_sent = $2, disconnect_reason = 'CLIENT_DISCONNECTED'
         WHERE id = $3`,
        [sessionInfo.bytesIn, sessionInfo.bytesOut, dbSessionId]
      ).catch(e => console.error(e.message));
    }
    broadcastDashboardStats();
  });

  socket.on('error', (err) => {
    console.error(`[Socket Error] ${socketId}:`, err.message);
  });
});

tcpServer.listen(TCP_PORT, '0.0.0.0', () => {
  console.log(`[TCP Gateway] Listening on 0.0.0.0:${TCP_PORT}`);
});

// 3. Web Management UI & REST/WS API (Port 3000)
const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });

app.use(express.json());

// API: Manual connection termination
app.post('/api/connections/:socketId/disconnect', (req, res) => {
  const client = activeConnections.get(req.params.socketId);
  if (!client) {
    return res.status(404).json({ error: 'Connection not found' });
  }
  client.socketRef.destroy();
  activeConnections.delete(req.params.socketId);
  broadcastDashboardStats();
  res.json({ success: true, message: 'Connection terminated' });
});

// Embedded EMQX-Style Dashboard
app.get('/', (req, res) => {
  res.send(`
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>Olectra IoT - TCP Gateway Console</title>
  <script src="https://cdn.tailwindcss.com"></script>
  <script src="/socket.io/socket.io.js"></script>
</head>
<body class="bg-slate-950 text-slate-100 font-mono">
  <div class="max-w-7xl mx-auto p-6 space-y-6">
    <header class="flex justify-between items-center border-b border-slate-800 pb-4">
      <div>
        <h1 class="text-2xl font-bold text-emerald-400">Olectra IoT Gateway Console</h1>
        <p class="text-xs text-slate-400">Node: iot.olectra.com | TCP Port: 9000</p>
      </div>
      <span class="px-3 py-1 bg-emerald-500/10 text-emerald-400 border border-emerald-500/30 rounded-full text-xs">
        ● Cluster Online
      </span>
    </header>

    <!-- Metrics Cards -->
    <div class="grid grid-cols-1 md:grid-cols-3 gap-4">
      <div class="bg-slate-900 border border-slate-800 p-4 rounded-xl">
        <div class="text-xs text-slate-400">Live Active Connections</div>
        <div id="metric-conn" class="text-3xl font-bold text-cyan-400 mt-2">0</div>
      </div>
      <div class="bg-slate-900 border border-slate-800 p-4 rounded-xl">
        <div class="text-xs text-slate-400">Total Ingestion Throughput</div>
        <div id="metric-bytes" class="text-3xl font-bold text-emerald-400 mt-2">0 KB</div>
      </div>
      <div class="bg-slate-900 border border-slate-800 p-4 rounded-xl">
        <div class="text-xs text-slate-400">Target Concurrency</div>
        <div class="text-3xl font-bold text-slate-300 mt-2">100+ Nodes</div>
      </div>
    </div>

    <!-- Active Connections Table -->
    <div class="bg-slate-900 border border-slate-800 rounded-xl overflow-hidden shadow">
      <div class="p-4 border-b border-slate-800 font-semibold text-sm">Active TCP Connections</div>
      <table class="w-full text-left text-xs">
        <thead class="bg-slate-800 text-slate-400 uppercase">
          <tr>
            <th class="p-3">Socket ID</th>
            <th class="p-3">Remote Client</th>
            <th class="p-3">Connected At</th>
            <th class="p-3">Bytes In</th>
            <th class="p-3">Action</th>
          </tr>
        </thead>
        <tbody id="connections-body" class="divide-y divide-slate-800"></tbody>
      </table>
    </div>
  </div>

  <script>
    const socket = io();
    socket.on('stats_update', (data) => {
      document.getElementById('metric-conn').innerText = data.activeCount;
      document.getElementById('metric-bytes').innerText = (data.totalBytesIn / 1024).toFixed(2) + ' KB';

      const tbody = document.getElementById('connections-body');
      tbody.innerHTML = '';
      data.connections.forEach(c => {
        const row = document.createElement('tr');
        row.className = 'hover:bg-slate-800/40';
        row.innerHTML = \`
          <td class="p-3 text-slate-300">\${c.socketId.substring(0, 8)}...</td>
          <td class="p-3">\${c.ip}:\${c.port}</td>
          <td class="p-3 text-slate-400">\${new Date(c.connectedAt).toLocaleTimeString()}</td>
          <td class="p-3 font-semibold text-emerald-400">\${c.bytesIn} B</td>
          <td class="p-3">
            <button onclick="kickClient('\${c.socketId}')" class="px-2 py-1 bg-rose-600/20 text-rose-400 hover:bg-rose-600/40 border border-rose-500/30 rounded">Disconnect</button>
          </td>
        \`;
        tbody.appendChild(row);
      });
    });

    async function kickClient(id) {
      await fetch('/api/connections/' + id + '/disconnect', { method: 'POST' });
    }
  </script>
</body>
</html>
  `);
});

function broadcastDashboardStats() {
  const connList = [];
  let totalBytes = 0;

  for (const [id, info] of activeConnections.entries()) {
    totalBytes += info.bytesIn;
    connList.push({
      socketId: id,
      ip: info.ip,
      port: info.port,
      connectedAt: info.connectedAt,
      bytesIn: info.bytesIn
    });
  }

  io.emit('stats_update', {
    activeCount: activeConnections.size,
    totalBytesIn: totalBytes,
    connections: connList
  });
}

const HTTP_PORT = process.env.HTTP_PORT || 3000;
server.listen(HTTP_PORT, () => {
  console.log(`[Web Console] Listening on http://0.0.0.0:${HTTP_PORT}`);
});
```

---

## 5. Nginx Configuration (`iot.olectra.com`)

To expose both **raw TCP port 9000** for hardware devices and **HTTPS port 443** for the EMQX-style dashboard, configure `/etc/nginx/nginx.conf`:

```nginx
# Top-level stream block for raw TCP load balancing/passthrough
stream {
    upstream tcp_backend {
        server 127.0.0.1:9000;
    }

    server {
        listen 9000;
        proxy_pass tcp_backend;
        proxy_timeout 1h;
        proxy_connect_timeout 5s;
    }
}

http {
    upstream web_console {
        server 127.0.0.1:3000;
    }

    server {
        listen 80;
        server_name iot.olectra.com;
        return 301 https://$host$request_uri;
    }

    server {
        listen 443 ssl;
        server_name iot.olectra.com;

        ssl_certificate /etc/letsencrypt/live/iot.olectra.com/fullchain.pem;
        ssl_certificate_key /etc/letsencrypt/live/iot.olectra.com/privkey.pem;

        location / {
            proxy_pass http://web_console;
            proxy_http_version 1.1;
            proxy_set_header Upgrade $http_upgrade;
            proxy_set_header Connection "upgrade";
            proxy_set_header Host $host;
            proxy_set_header X-Real-IP $remote_addr;
        }
    }
}
```

---

## 6. Linux Kernel Tuning for High Concurrency ($\ge 100$ to $10,000+$)

Apply these settings in `/etc/sysctl.conf` to prevent socket starvation and file descriptor limits:

```ini
# Increase system open file limits
fs.file-max = 2097152

# TCP buffer and backlog adjustments
net.core.somaxconn = 4096
net.ipv4.tcp_max_syn_backlog = 4096

# Fast recycling of dead TCP connections
net.ipv4.tcp_fin_timeout = 15
net.ipv4.tcp_keepalive_time = 300
net.ipv4.tcp_keepalive_intvl = 15
net.ipv4.tcp_keepalive_probes = 5
```

Increase user limits in `/etc/security/limits.conf`:
```text
* soft nofile 65535
* hard nofile 65535
```

---

## 7. Systemd Service Deployment

Create `/etc/systemd/system/iot-tcp-gateway.service`:

```ini
[Unit]
Description=Olectra IoT TCP Gateway & Management Dashboard
After=network.target postgresql.service

[Service]
Type=simple
User=ubuntu
WorkingDirectory=/opt/olectra-iot
Environment=NODE_ENV=production
Environment=TCP_PORT=9000
Environment=HTTP_PORT=3000
Environment=PGHOST=localhost
Environment=PGPORT=5432
Environment=PGDATABASE=olectra_iot
Environment=PGUSER=postgres
Environment=PGPASSWORD=your_secure_password
ExecStart=/usr/bin/node server.js
Restart=always
RestartSec=5
LimitNOFILE=65535

[Install]
WantedBy=multi-user.target
```

Enable and start:
```bash
sudo systemctl daemon-reload
sudo systemctl enable --now iot-tcp-gateway
```