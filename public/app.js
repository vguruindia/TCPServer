import { decodeValue, normalizeRule } from '/decode.js';
import { setupThemeToggle } from '/theme.js';
const $ = id => document.getElementById(id);
let socket, view = 'connections', stats, rows = [], shown = [], previous, user = null, pendingConfirm = null, customers = [], ticks = 0;
const samples = Array(60).fill(0);
const isAdmin = () => user?.role === 'admin';
const formatBytes = value => { const n = Number(value); if (n < 1024) return `${n} B`; const i = Math.min(3, Math.floor(Math.log(n)/Math.log(1024))); return `${(n/1024**i).toFixed(1)} ${['B','KB','MB','GB'][i]}`; };
const date = value => value ? new Date(value).toLocaleString() : '—';
const payloadAscii = hex => (hex.match(/[0-9a-f]{2}/gi) || []).map(byte => {
  const value = Number.parseInt(byte, 16);
  return value >= 32 && value <= 126 ? String.fromCharCode(value) : '.';
}).join('');
async function api(path, options = {}) {
  const response = await fetch('/api/'+path, { ...options, headers: { 'Content-Type': 'application/json' } });
  const data = await response.json().catch(() => { throw new Error(response.status === 404 ? 'This page needs the updated gateway service. Run the database migration and restart iot-tcp-gateway.' : `Request failed (HTTP ${response.status})`); });
  if (!response.ok) { if (response.status === 401 && path !== 'login') showLogin(); throw new Error(data.error || 'Request failed'); }
  return data;
}
const send = (path, method, body) => api(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
function showLogin() { socket?.disconnect(); user = null; $('login').hidden = false; $('console').hidden = true; }
function showConsole(current) {
  user = current;
  $('users-nav').hidden = !isAdmin();
  document.querySelector('[data-view=connections]').click();
  $('login').hidden = true; $('console').hidden = false;
  socket?.disconnect(); socket = io();
  socket.on('connect', () => $('live').textContent = '● Live connection');
  socket.on('disconnect', () => $('live').textContent = 'Reconnecting…');
  socket.on('connect_error', () => { $('live').textContent = 'Connection unavailable'; api('me').catch(() => {}); });
  socket.on('stats_update', update);
}
function setPasswordVisible(visible) {
  const input = $('login-password'), toggle = $('password-toggle');
  input.type = visible ? 'text' : 'password';
  toggle.setAttribute('aria-pressed', String(visible)); toggle.setAttribute('aria-label', visible ? 'Hide password' : 'Show password');
}
setPasswordVisible(false);
$('password-toggle').addEventListener('click', () => { const input = $('login-password'); setPasswordVisible(input.type === 'password'); input.focus(); });
$('login-form').addEventListener('submit', async event => {
  event.preventDefault(); const form = event.currentTarget, button = form.querySelector('button[type=submit]'); button.disabled = true;
  try { const result = await api('login', { method: 'POST', body: JSON.stringify(Object.fromEntries(new FormData(form))) }); form.password.value = ''; setPasswordVisible(false); $('login-error').textContent = ''; showConsole(result); }
  catch (error) { $('login-error').textContent = error.message; } finally { button.disabled = false; }
});
// Theme: theme-init.js applied it before paint; this keeps the toggles working. Guarded so a theme
// problem stays cosmetic.
try {
  const storage = (() => { try { return window.localStorage; } catch { return undefined; } })(); // the getter itself can throw
  setupThemeToggle({ root: document.documentElement, buttons: [$('theme-toggle'), $('login-theme-toggle')], storage,
    darkQuery: window.matchMedia?.('(prefers-color-scheme: dark)') });
} catch (error) { console.error('Theme toggle:', error); }
$('logout').onclick = async () => { try { await api('logout', { method: 'POST' }); showLogin(); } catch (error) { $('notice').textContent = error.message; } };
function update(data) {
  stats = data;
  $('active-count').textContent = data.activeCount.toLocaleString();
  $('capacity').textContent = `${data.maxConnections.toLocaleString()} connection capacity · ${data.accessMode === 'enforce' ? 'Enforcing allowlist' : data.accessMode ? 'Monitor mode' : 'Allowlist not active'}`;
  $('bytes').textContent = formatBytes(data.totalBytesIn);
  const now = Date.now(), rate = previous ? Math.max(0, (data.totalBytesIn-previous.bytes)*1000/(now-previous.time)) : 0;
  previous = { bytes: data.totalBytesIn, time: now };
  $('rate').textContent = formatBytes(Math.round(rate))+'/s';
  $('chunks').textContent = `${data.chunks.toLocaleString()} TCP chunks received`;
  $('uptime').textContent = data.uptime < 60 ? `${data.uptime}s` : data.uptime < 3600 ? `${Math.floor(data.uptime/60)}m` : `${Math.floor(data.uptime/3600)}h ${Math.floor(data.uptime%3600/60)}m`;
  $('errors').textContent = `${data.errors} persistence errors · ${(data.rejected ?? 0).toLocaleString()} unrecognised connections`;
  samples.push(rate); samples.shift();
  const max = Math.max(...samples, 1), points = samples.map((n,i) => `${i*1000/59},${115-n/max*100}`);
  $('line').setAttribute('d', 'M'+points.join(' L'));
  $('area').setAttribute('d', `M0,120 L${points.join(' L')} L1000,120 Z`);
  if (view === 'connections') { rows = data.connections; render(); }
  // Keep the detected list current, but never rebuild it under an open customer picker or dialog.
  if ((view === 'detected' || view === 'live') && ++ticks % 5 === 0 && !(document.activeElement?.tagName === 'SELECT') && !$('confirm').open) refresh();
}

const chip = (label, kind) => { const span = document.createElement('span'); span.className = `chip ${kind}`; span.textContent = label; return span; };
const accessChip = row => row.access === 'allowed' ? chip('Allowed', 'ok') : row.access === 'identifying' ? chip('Identifying', 'muted') : chip(row.deviceId ? 'Not on allowlist' : 'No device ID', 'warn');
const action = (label, onClick, kind = '') => ({ label, onClick, kind });
const onOff = value => value === null ? '—' : value ? 'On' : 'Off';
const packetChip = (name, live) => chip(`${name === 'NORMAL' ? 'Normal' : name.replace(/_/g, ' ').toLowerCase().replace(/^./, c => c.toUpperCase())}${live === false ? ' · history' : ''}`, name === 'NORMAL' ? (live === false ? 'muted' : 'ok') : 'warn');
const storageChip = status => status === 'allowed' ? chip('Stored', 'ok') : status === 'disabled' ? chip('Disabled', 'bad') : chip('Not allowed', 'warn');
function liveCell(online) { const span = document.createElement('span'), dot = document.createElement('span'); dot.className = online ? 'live on' : 'live'; span.append(dot, online ? 'Online' : 'Offline'); return span; }
// Admins pick the customer in place; the mapping is saved immediately and is independent of storage.
function customerCell(row) {
  const label = row.customer_name ? `${row.customer_name} (${row.customer_code})` : '—';
  if (!isAdmin()) return label;
  const select = document.createElement('select');
  select.setAttribute('aria-label', `Customer for ${row.device_id}`);
  select.append(new Option('No customer', ''));
  for (const c of customers) select.append(new Option(`${c.name} (${c.code})`, c.id));
  select.value = row.customer_id || '';
  select.onchange = () => mutate(() => select.value ? send('customer-mappings', 'PUT', { deviceIds: [row.device_id], customerId: select.value }) : send(`customer-mappings/${path(row.device_id)}`, 'DELETE'),
    select.value ? `${row.device_id} assigned to ${select.selectedOptions[0].textContent}.` : `${row.device_id} unassigned.`);
  return select;
}
const deviceFilters = { all: ['All devices', () => true], not_allowed: ['Not allowed', r => r.status === 'not_allowed'], allowed: ['Allowed', r => r.status === 'allowed'],
  disabled: ['Disabled', r => r.status === 'disabled'], unassigned: ['No customer', r => !r.customer_id], online: ['Online now', r => r.online] };
const conversionFilters = { all: ['All fields', () => true], pending: ['Pending review', r => r.status === 'pending'], accepted: ['Accepted', r => r.status === 'accepted'],
  rejected: ['Rejected', r => r.status === 'rejected'], confirmed: ['Confirmed (official)', r => r.status === 'confirmed'],
  doubt: ['Suggestion is a doubt', r => ['unknown', 'possible'].includes(r.suggestion?.confidence)], flagged: ['Out of range now', r => r.current.outOfRange > 0] };

// Conversions: text of a rule, a decoded value, and statistics over sample packets.
const num = v => Number.isInteger(v) ? String(v) : String(Number(v.toFixed(6)));
function ruleText(rule) {
  if (!rule) return '—';
  if (rule.type === 'text') return 'Text';
  const parts = ['hex → decimal'];
  if (rule.scale !== 1) parts.push(`× ${num(rule.scale)}`);
  if (rule.offset) parts.push(`${rule.offset < 0 ? '−' : '+'} ${num(Math.abs(rule.offset))}`);
  if (rule.unit) parts.push(rule.unit);
  if (rule.min !== null || rule.max !== null) parts.push(`[${rule.min ?? '…'} to ${rule.max ?? '…'}]`);
  if (rule.enum) parts.push('named values');
  return parts.join(' ');
}
const shownValue = d => !d || d.status === 'missing' ? '—' : d.status === 'not_available' ? 'Not available' : d.status === 'invalid' ? `Not hex (${d.raw})` : d.label !== null && d.label !== undefined ? `${d.label} (${num(d.value)})` : typeof d.value === 'number' ? `${num(d.value)}${d.unit ? ' '+d.unit : ''}` : String(d.value);
function fieldStats(rule, raws) {
  const s = { count: 0, outOfRange: 0, notAvailable: 0, invalid: 0, min: null, max: null, distinct: new Map() };
  if (!rule) return s;
  for (const raw of raws) {
    const d = decodeValue(raw, rule); s.count++;
    if (d.status === 'not_available') s.notAvailable++; else if (d.status === 'invalid') s.invalid++;
    if (d.status === 'out_of_range') s.outOfRange++;
    if (typeof d.value === 'number') { s.min = s.min === null ? d.value : Math.min(s.min, d.value); s.max = s.max === null ? d.value : Math.max(s.max, d.value); }
    s.distinct.set(raw, (s.distinct.get(raw) || 0) + 1);
  }
  return s;
}
function statsText(s, rule) {
  if (!s.count) return 'No samples yet';
  const range = s.min === null ? '' : s.min === s.max ? `${num(s.min)}` : `${num(s.min)} to ${num(s.max)}`;
  return [range && `${range}${rule?.unit ? ' '+rule.unit : ''}`, s.outOfRange && `${s.outOfRange} out of range`, s.notAvailable && `${s.notAvailable} n/a`, s.invalid && `${s.invalid} not hex`].filter(Boolean).join(' · ') || '—';
}
const confidenceChip = c => !c ? '—' : chip(c === 'confirmed' ? 'Documented' : c === 'likely' ? 'Likely' : c === 'possible' ? 'Possible – check' : 'Unknown – doubt', c === 'confirmed' || c === 'likely' ? 'ok' : c === 'possible' ? 'warn' : 'bad');
// A cell of stacked lines; strings in sub positions (objects {sub}) are shown small and grey.
function lines(...items) {
  const span = document.createElement('span'); span.className = 'lines';
  for (const item of items.filter(i => i !== null && i !== undefined && i !== '')) {
    if (item instanceof Node) { const wrap = document.createElement('span'); wrap.append(item); span.append(wrap); }
    else if (typeof item === 'object') { const sub = document.createElement('span'); sub.className = 'sub'; sub.textContent = item.sub; span.append(sub); }
    else { const line = document.createElement('span'); line.textContent = item; span.append(line); }
  }
  return span;
}
const STATUS = { pending: ['Pending review', 'muted'], accepted: ['Accepted', 'ok'], rejected: ['Rejected', 'bad'], confirmed: ['Confirmed (official)', 'ok'] };
const sameRule = (a, b) => a && b && ['type', 'scale', 'offset', 'unit', 'min', 'max'].every(k => (a[k] ?? null) === (b[k] ?? null)) && JSON.stringify(a.invalid ?? []) === JSON.stringify(b.invalid ?? []) && JSON.stringify(a.enum ?? null) === JSON.stringify(b.enum ?? null);
function decisionCell(row) {
  const [label, kind] = STATUS[row.status] ?? STATUS.pending;
  const usesSuggestion = row.status === 'accepted' && sameRule(row.rule, row.suggestion);
  const box = lines(chip(label, kind), row.status === 'accepted' ? { sub: usesSuggestion ? 'suggested conversion' : 'own conversion' } : null,
    row.updated_by ? { sub: `${row.updated_by} · ${date(row.updated_at)}` } : null);
  const buttons = document.createElement('span'); buttons.className = 'decision';
  const add = (text, kindClass, onClick) => { const b = document.createElement('button'); b.type = 'button'; b.textContent = text; if (kindClass) b.className = kindClass; b.onclick = onClick; buttons.append(b); };
  if (isAdmin() && row.suggestion && row.status !== 'confirmed' && !usesSuggestion)
    add('Accept', 'ok', () => mutate(() => send(`conversions/${row.name}/accept`, 'POST'), `${row.description}: suggestion accepted.`));
  if (isAdmin() && row.suggestion && row.status !== 'rejected' && row.status !== 'confirmed')
    add('Reject', '', () => confirmAction('Reject the suggestion?', `${row.description} will stay hex → decimal and be marked as reviewed. You can change this later.`, 'Reject',
      reason => send(`conversions/${row.name}/reject`, 'POST', { reason }), { input: 'Reason (optional)' }));
  add(isAdmin() ? 'Edit' : 'Try', 'ok', () => openConversion(row));
  if (isAdmin() && row.status !== 'pending')
    add('Undo', '', () => confirmAction('Undo the decision?', `${row.description} goes back to Pending review with hex → decimal.`, 'Undo', () => send(`conversions/${row.name}`, 'DELETE')));
  box.append(buttons);
  return box;
}
function twoLines(main, sub) { const span = document.createElement('span'); span.textContent = main; const small = document.createElement('span'); small.className = 'sub'; small.textContent = sub; span.append(small); return span; }
function clockCell(seconds) {
  if (seconds === null || seconds === undefined) return '—';
  const abs = Math.abs(seconds), text = abs < 3600 ? `${Math.round(abs/60)} min` : `${Math.floor(abs/3600)} h ${Math.round(abs%3600/60)} m`;
  if (abs <= 120) return chip(`OK (${seconds >= 0 ? '+' : '−'}${abs} s)`, 'ok');
  const c = chip(seconds > 0 ? `Device ${text} behind` : `Device ${text} ahead`, 'warn');
  c.title = Math.abs(abs - 19800) <= 600 ? (seconds > 0 ? 'About 5 h 30 m behind: the gateway reads device time as IST but the device sends UTC. Check DEVICE_TIME_OFFSET_MINUTES (should be 0).' : 'About 5 h 30 m ahead: the device sends IST. Set DEVICE_TIME_OFFSET_MINUTES=330.') : 'Device clock and gateway clock disagree (or the packet was delayed).';
  return c;
}
let convSamples = [], sampleDevice = '';
async function loadConversionRows() {
  const [fields, recent] = await Promise.all([api('conversions'), api(`conversions/samples?limit=300${sampleDevice ? '&deviceId='+encodeURIComponent(sampleDevice) : ''}`)]);
  convSamples = recent;
  return fields.map(f => {
    const raws = convSamples.map(p => p.vehicle_data?.[f.name]).filter(v => v !== undefined && v !== null);
    return { ...f, raws, latest: raws[0], current: fieldStats(f.rule, raws), suggested: fieldStats(f.suggestion, raws) };
  });
}
function confirmAction(title, text, label, run, { input = null } = {}) {
  $('confirm-title').textContent = title; $('confirm-text').textContent = text; $('confirm-disconnect').textContent = label;
  $('confirm-input-label').hidden = !input; $('confirm-input').value = '';
  if (input) $('confirm-input-caption').textContent = input;
  pendingConfirm = run; $('confirm').showModal();
}
async function mutate(run, success) {
  $('notice').textContent = '';
  try { await run(); if (success) $('notice').textContent = success; await refresh(); }
  catch (error) { $('notice').textContent = error.message; }
}
const path = id => encodeURIComponent(id);
const config = {
  users: { title: 'User management', table: 'Console users', caption: 'Manage dashboard access · New accounts have the user role', search: 'Search users…', empty: 'Create an account using the form above.', source: 'users',
    columns: ['Username','Role','Status','Created at','Last login'], values: row => [row.username, row.role, row.enabled ? 'Enabled' : 'Disabled', date(row.created_at), date(row.last_login_at)] },
  connections: { title: 'Gateway overview', table: 'Active connections', caption: 'Persistent TCP sessions connected to this gateway', search: 'Search socket, device or IP…', empty: 'Connect a device to TCP port 9000 to see activity.', truncate: true,
    columns: ['Socket ID','Device','Access','Remote client','Connected at','Bytes in','Last activity','Action'],
    values: row => [row.socketId, row.deviceId || '—', accessChip(row), `${row.ip}:${row.port}`, date(row.connectedAt), formatBytes(row.bytesIn), date(row.lastActivity)],
    actions: row => isAdmin() ? [action('Disconnect', () => confirmAction('Disconnect device?', 'The TCP connection will close immediately. The device may reconnect automatically.', 'Disconnect', () => send(`connections/${row.socketId}/disconnect`, 'POST')))] : [] },
  sessions: { title: 'Session history', table: 'Recent sessions', caption: 'The latest 100 persisted connections', search: 'Search socket, device or IP…', empty: 'Connect a device to TCP port 9000 to see activity.', truncate: true, source: 'sessions',
    columns: ['Socket ID','Device','Remote client','Connected at','Bytes in','Disconnected at','Reason'], values: row => [row.socket_id, row.device_id || '—', `${row.remote_ip}:${row.remote_port}`, date(row.connected_at), formatBytes(row.bytes_received), date(row.disconnected_at), row.disconnect_reason || 'Active'] },
  payloads: { title: 'Payload inspector', table: 'Raw payloads', caption: 'The latest 100 raw TCP chunks shown as hex and ASCII · non-printable bytes appear as dots', search: 'Search payloads…', empty: 'Connect a device to TCP port 9000 to see activity.', truncate: true, source: 'payloads',
    columns: ['Socket ID','Received at','Size','Hexadecimal payload','ASCII payload'], values: row => [row.socket_id, date(row.received_at), formatBytes(row.payload_size_bytes), { code: row.payload_hex }, { code: payloadAscii(row.payload_hex), ascii: true }] },
  devices: { title: 'Device allowlist', table: 'Allowed devices', caption: 'In enforce mode only these device IDs are stored; data from every other device is discarded', search: 'Search device ID, label or customer…', empty: 'No devices yet. Add device IDs above, or allow them from Detected devices.', source: 'devices',
    columns: ['Device ID','Label','Customer','Status','Last connection','Added','Action'],
    values: row => [row.device_id, row.label || '—', row.customer_name ? `${row.customer_name} (${row.customer_code})` : '—', row.enabled ? chip('Allowed', 'ok') : chip('Disabled', 'bad'), date(row.last_seen_at), `${date(row.created_at)}${row.created_by ? ' · '+row.created_by : ''}`],
    actions: row => !isAdmin() ? [] : [
      row.enabled ? action('Disable', () => mutate(() => send(`devices/${path(row.device_id)}`, 'PATCH', { enabled: false }), `${row.device_id} disabled.`))
                  : action('Enable', () => mutate(() => send(`devices/${path(row.device_id)}`, 'PATCH', { enabled: true }), `${row.device_id} enabled.`), 'ok'),
      action('Remove', () => confirmAction('Remove device?', `${row.device_id} will be removed from the allowlist. In enforce mode its data is discarded from now on and any live connection closes. Its customer mapping is kept.`, 'Remove', () => send(`devices/${path(row.device_id)}`, 'DELETE')))] },
  conversions: { title: 'Field conversions', table: 'Vehicle data fields (BSTPL 22–164)', caption: 'Baseline is hex → decimal. Compare it with the suggested conversion on recent packets (last 7 days, up to 300), try your own, and save what fits. Stored data is never changed.', search: 'Search field or note…', empty: 'No fields.', load: loadConversionRows, filters: conversionFilters,
    tableClass: 'conv-table',
    columns: ['#','Field','Latest raw','In use now','Suggested','Notes and doubts','Decision'],
    values: row => {
      const latest = v => row.latest === undefined ? '—' : shownValue(decodeValue(row.latest, v));
      return [String(row.number), lines(row.description, { sub: row.name }), row.latest ?? '—',
        lines(latest(row.rule), { sub: ruleText(row.rule) }, { sub: `Seen: ${statsText(row.current, row.rule)}` }),
        row.suggestion ? lines(latest(row.suggestion), { sub: ruleText(row.suggestion) }, { sub: `Seen: ${statsText(row.suggested, row.suggestion)}` }, confidenceChip(row.suggestion.confidence)) : 'No suggestion',
        { text: [row.suggestion?.reason, row.custom && row.rule.note && !row.rule.note.startsWith('Accepted suggestion') ? `Decision note: ${row.rule.note}` : ''].filter(Boolean).join(' ') || '—', wrap: true },
        decisionCell(row)];
    } },
  live: { title: 'Live data', table: 'Latest data per device', caption: 'The most recent parsed packet from each allowed device · updates every 5 seconds', search: 'Search device, customer or firmware…', empty: 'No parsed data yet. Allowed devices appear here after their first BSTPL packet.', source: 'devices/live', autoRefresh: true,
    columns: ['Device ID','Customer','Live','Packet','Device time','Clock check','Position','Speed','SOC','Ignition','Main power','Int. battery','Satellites · GSM','Firmware','Received','Action'],
    values: row => [row.device_id, row.customer_name ? `${row.customer_name} (${row.customer_code})` : '—', liveCell(row.online), packetChip(row.packet_name, row.live), twoLines(date(row.device_time), `sent as ${row.device_clock || '—'}`), clockCell(row.clock_offset_seconds),
      row.latitude === null ? '—' : `${row.latitude.toFixed(6)}, ${row.longitude.toFixed(6)}${row.gps_valid ? '' : ' (no fix)'}`, `${row.speed_kmph} km/h`, shownValue(row.values?.soc), onOff(row.ignition), onOff(row.main_power),
      row.internal_battery_v === null ? '—' : `${row.internal_battery_v.toFixed(2)} V`, `${row.satellites} · ${row.gsm_signal}`, row.firmware || '—', date(row.received_at)],
    actions: row => [action('History', () => openPackets(row.device_id), 'ok')], actionsForAll: true },
  packets: { title: () => `Packets from ${packetDevice}`, table: 'Recent packets', caption: 'The latest 200 parsed packets, newest first · vehicle fields are shown as sent by the device', search: 'Search packets…', empty: 'No packets stored for this device yet.', source: () => `devices/${encodeURIComponent(packetDevice)}/packets?limit=200`,
    columns: ['Packet ID','Packet','Device time','Received','Position','Speed','Ignition','Main power','Int. battery','Vehicle data'],
    values: row => [row.id, packetChip(row.packet_name, row.live), date(row.device_time), date(row.received_at), row.latitude === null ? '—' : `${row.latitude.toFixed(6)}, ${row.longitude.toFixed(6)}${row.gps_valid ? '' : ' (no fix)'}`,
      `${row.speed_kmph} km/h`, onOff(row.ignition), onOff(row.main_power), row.internal_battery_v === null ? '—' : `${row.internal_battery_v.toFixed(2)} V`,
      { code: row.values ? Object.entries(row.values).map(([k, d]) => `${k}=${shownValue(d)}${d.status === 'out_of_range' ? ' [out of range]' : ''} (${d.raw})`).join('  ') : '—' }] },
  parseErrors: { title: 'Parse errors', table: 'Packets that could not be parsed', caption: 'From allowed devices, last 30 days · at most 20 logged per connection', search: 'Search device or error…', empty: 'No parse errors. Every packet from allowed devices was understood.', source: 'packet-errors',
    columns: ['Device ID','Received','Error','Packet start'], values: row => [row.device_id || '—', date(row.received_at), row.error, { code: row.frame_excerpt || '' }] },
  detected: { title: 'Detected devices', table: 'Devices sending data', caption: 'Every IMEI / Vehicle ID parsed from incoming packets · updates every 5 seconds', search: 'Search IMEI, customer or IP…', empty: 'No device IDs have been parsed yet. They appear here as soon as a device sends its first packet.', source: 'devices/detected', filters: deviceFilters, defaultFilter: 'not_allowed',
    columns: ['IMEI / Device ID','Protocol','Live','Storage','Customer','Connections','Data received','First seen','Last seen','Last IP','Action'],
    values: row => [row.device_id, row.protocol || '—', liveCell(row.online), storageChip(row.status), customerCell(row), row.connections.toLocaleString(), formatBytes(row.bytes_received), date(row.first_seen_at), date(row.last_seen_at), row.last_ip || '—'],
    actions: row => !isAdmin() ? [] : [
      row.status === 'allowed' ? action('Stop storing', () => confirmAction('Stop storing this device?', `${row.device_id} will be disabled on the allowlist. In enforce mode its data is discarded and its live connection closes.`, 'Stop storing', () => send(`devices/${path(row.device_id)}`, 'PATCH', { enabled: false })))
        : row.status === 'disabled' ? action('Allow storing', () => mutate(() => send(`devices/${path(row.device_id)}`, 'PATCH', { enabled: true }), `${row.device_id} allowed again.`), 'ok')
        : action('Allow storing', () => mutate(() => send('devices', 'POST', { deviceIds: [row.device_id] }), `${row.device_id} allowed. Its data is stored from its next connection.`), 'ok'),
      action('Forget', () => mutate(() => send(`devices/detected/${path(row.device_id)}`, 'DELETE')))] },
  customers: { title: 'Customers', table: 'Customers', caption: 'Customers and how many devices are mapped to each', search: 'Search customers…', empty: 'No customers yet. Create one using the form above.', source: 'customers',
    columns: ['Code','Name','Devices','Created at','Action'], values: row => [row.code, row.name, row.device_count.toLocaleString(), date(row.created_at)],
    actions: row => !isAdmin() ? [] : [action('Delete', () => confirmAction('Delete customer?', `${row.name} will be deleted. Customers with mapped devices cannot be deleted.`, 'Delete', () => send(`customers/${row.id}`, 'DELETE')))] },
  mappings: { title: 'Customer mapping', table: 'Device to customer mapping', caption: 'Which customer each device belongs to · independent of the allowlist', search: 'Search device ID or customer…', empty: 'No devices are mapped yet. Assign devices using the form above.', source: 'customer-mappings',
    columns: ['Device ID','Customer','On allowlist','Assigned','Action'],
    values: row => [row.device_id, `${row.customer_name} (${row.customer_code})`, row.allowed ? chip('Yes', 'ok') : chip('No', 'muted'), `${date(row.assigned_at)}${row.assigned_by ? ' · '+row.assigned_by : ''}`],
    actions: row => !isAdmin() ? [] : [action('Unassign', () => mutate(() => send(`customer-mappings/${path(row.device_id)}`, 'DELETE')))] }
};

async function loadMode() {
  try {
    const result = await api('gateway/access-mode');
    document.querySelectorAll('[data-mode]').forEach(button => { button.setAttribute('aria-pressed', String(button.dataset.mode === result.mode)); button.disabled = !isAdmin(); });
    $('mode-caption').textContent = (result.mode === 'enforce' ? 'Enforce: data from devices not on the allowlist is discarded and their connections close.' : 'Monitor only: every device is stored; devices not on the allowlist are listed under Detected devices as Not allowed.') + (result.updatedBy ? ` Set by ${result.updatedBy} on ${date(result.updatedAt)}.` : '');
  } catch (error) { $('mode-caption').textContent = error.message; }
}
async function loadCustomers() {
  try {
    customers = await api('customers');
    const select = $('mapping-customer'), current = select.value;
    select.replaceChildren(new Option(customers.length ? 'Choose a customer…' : 'Create a customer first', ''));
    for (const c of customers) select.append(new Option(`${c.name} (${c.code})`, c.id));
    select.value = customers.some(c => c.id === current) ? current : '';
  } catch (error) { $('mapping-status').textContent = error.message; }
}
async function refresh() {
  const requestedView = view;
  if (view === 'devices') loadMode();
  if (view === 'mappings' || view === 'detected') await loadCustomers();
  const { source, load } = config[requestedView];
  try { const result = requestedView === 'connections' ? (await api('stats')).connections : load ? await load() : await api(typeof source === 'function' ? source() : source); if (view !== requestedView) return; rows = result; render(); }
  catch (error) { $('notice').textContent = error.message; }
}
// Shows a view; nav buttons pass themselves, views without a nav entry (packet history) pass the button to highlight.
function setView(name, button, crumb) {
  view = name; rows = []; $('search').value = ''; $('notice').textContent = ''; $('conversion-panel').hidden = true;
  const conf = config[view];
  $('filter').hidden = !conf.filters; $('bulk-allow').hidden = view !== 'detected' || !isAdmin();
  $('filter').replaceChildren(...Object.entries(conf.filters || {}).map(([key, [label]]) => new Option(label, key)));
  if (conf.defaultFilter) $('filter').value = conf.defaultFilter;
  document.querySelectorAll('[data-view]').forEach(b => b.classList.toggle('active', b === button));
  document.querySelectorAll('[data-panel]').forEach(panel => panel.hidden = panel.dataset.panel !== view || (panel.classList.contains('admin-only') && !isAdmin()));
  document.querySelectorAll('form.admin-only').forEach(form => form.hidden = !isAdmin());
  $('search').placeholder = conf.search;
  $('title').textContent = typeof conf.title === 'function' ? conf.title() : conf.title; $('crumb').textContent = crumb ?? button.textContent.trim().slice(2).trim();
  $('table-caption').textContent = conf.caption; $('traffic-panel').hidden = view !== 'connections';
  $('table-note').textContent = view === 'connections' ? 'Live updates every second' : conf.source === 'sessions' || conf.source === 'payloads' ? 'Latest 100 records · Refresh to update' : 'Refresh to update';
  render(); refresh();
}
document.querySelectorAll('[data-view]').forEach(button => button.onclick = () => setView(button.dataset.view, button));
let packetDevice = null;
function openPackets(deviceId) { packetDevice = deviceId; setView('packets', document.querySelector('[data-view=live]'), `Live data / ${deviceId}`); }
function render() {
  const conf = config[view]; $('table-title').replaceChildren(document.createTextNode(conf.table+' '));
  const count = document.createElement('span'); count.className = 'count'; count.textContent = rows.length; $('table-title').append(count);
  const actionsShown = conf.actions && (isAdmin() || conf.actionsForAll);
  $('table-body').closest('table').className = conf.tableClass || '';
  const head = document.createElement('tr'); conf.columns.filter(label => label !== 'Action' || actionsShown).forEach(label => { const th = document.createElement('th'); th.textContent = label; head.append(th); }); $('table-head').replaceChildren(head);
  const query = $('search').value.toLowerCase();
  const match = conf.filters?.[$('filter').value]?.[1] ?? (() => true);
  const filtered = rows.filter(row => match(row) && (JSON.stringify(row) + (view === 'payloads' ? payloadAscii(row.payload_hex) : '')).toLowerCase().includes(query));
  shown = filtered;
  if (view === 'detected') { const n = filtered.filter(r => r.status !== 'allowed').length; $('bulk-allow').textContent = `Allow all shown (${n})`; $('bulk-allow').disabled = n === 0; }
  $('table-body').replaceChildren();
  for (const row of filtered) {
    const tr = document.createElement('tr');
    conf.values(row).forEach((value, i) => {
      const td = document.createElement('td');
      if (value instanceof Node) td.append(value);
      else if (value && value.wrap) { td.className = 'wrap'; td.textContent = value.text; }
      else if (value && typeof value === 'object') { const code = document.createElement('code'); if (value.ascii) code.className = 'ascii-payload'; code.textContent = value.code; td.append(code); }
      else if (i === 0 && conf.truncate) { td.textContent = value.slice(0,8)+'…'; td.title = value; }
      else td.textContent = value;
      tr.append(td);
    });
    if (actionsShown) {
      const td = document.createElement('td');
      for (const item of conf.actions(row)) { const button = document.createElement('button'); button.type = 'button'; button.textContent = item.label; if (item.kind) button.className = item.kind; button.onclick = item.onClick; td.append(button); }
      tr.append(td);
    }
    $('table-body').append(tr);
  }
  $('empty').hidden = filtered.length > 0;
  const filteredOut = !query && rows.length > 0; // records exist, the filter hides them all
  const allLabel = Object.values(conf.filters || {})[0]?.[0];
  $('empty').querySelector('h3').textContent = query || filteredOut ? 'No matching records' : view === 'connections' ? 'Waiting for connections' : 'No records yet';
  $('empty').querySelector('p').textContent = query ? 'Try a different search.' : filteredOut ? `Nothing matches this filter. Choose “${allLabel}” to see all ${rows.length}.` : conf.empty;
  $('empty').querySelector('code').hidden = !['connections','sessions','payloads'].includes(view);
}
$('cancel-disconnect').onclick = () => $('confirm').close();
$('confirm-disconnect').onclick = async () => {
  const button = $('confirm-disconnect'), run = pendingConfirm; button.disabled = true;
  try { await run($('confirm-input').value.trim()); $('confirm').close(); await refresh(); }
  catch (error) { $('confirm').close(); $('notice').textContent = error.message; }
  finally { button.disabled = false; }
};
$('refresh').onclick = refresh; $('search').oninput = render; $('filter').onchange = render;
$('bulk-allow').onclick = () => {
  const ids = shown.filter(r => r.status !== 'allowed').map(r => r.device_id);
  if (ids.length) confirmAction(`Allow ${ids.length} device${ids.length === 1 ? '' : 's'}?`, `Data from ${ids.length === 1 ? ids[0] : 'these devices'} will be stored from their next connection${ids.length > 1 ? ` (${ids.slice(0, 3).join(', ')}${ids.length > 3 ? '…' : ''})` : ''}.`, 'Allow', async () => {
    for (let i = 0; i < ids.length; i += 5000) await send('devices', 'POST', { deviceIds: ids.slice(i, i + 5000) });
  });
};
document.querySelectorAll('[data-mode]').forEach(button => button.onclick = () => {
  const mode = button.dataset.mode;
  if (button.getAttribute('aria-pressed') === 'true') return;
  const apply = () => send('gateway/access-mode', 'PUT', { mode }).then(loadMode);
  if (mode === 'enforce') confirmAction('Enforce the allowlist?', 'Data from devices that are not on the allowlist will be discarded, and their connections close now. Check Detected devices (filter: Not allowed) first so no fleet device is cut off.', 'Enforce', apply);
  else mutate(apply, 'Monitor mode on: every device is stored again.');
});
function bindForm(id, statusId, submit) {
  $(id).addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget, button = form.querySelector('button[type=submit]'), status = $(statusId);
    button.disabled = true; status.textContent = ''; status.classList.remove('error');
    try { status.textContent = await submit(Object.fromEntries(new FormData(form)), form); await refresh(); }
    catch (error) { status.textContent = error.message; status.classList.add('error'); }
    finally { button.disabled = false; }
  });
}
bindForm('device-add-form', 'device-add-status', async (data, form) => {
  const result = await send('devices', 'POST', { deviceIds: data.deviceIds, label: data.label });
  form.reset();
  return `${result.added} added${result.updated ? `, ${result.updated} already listed (re-enabled)` : ''}.`;
});
bindForm('customer-create-form', 'customer-create-status', async (data, form) => {
  const result = await send('customers', 'POST', data); form.reset();
  return `Customer ${result.name} created.`;
});
bindForm('mapping-form', 'mapping-status', async (data, form) => {
  const result = await send('customer-mappings', 'PUT', data); form.deviceIds.value = '';
  return `${result.assigned} device${result.assigned === 1 ? '' : 's'} assigned.`;
});
bindForm('user-create-form', 'user-create-status', async (data, form) => {
  try { const result = await send('users', 'POST', data); form.reset(); return `User ${result.username} created successfully.`; }
  finally { form.password.value = ''; }
});
api('me').then(showConsole).catch(showLogin);

// Field conversions editor: try a rule on the sample packets, then save it (administrators).
let editing = null;
const form = $('conv-form');
function fillForm(rule, official = false) {
  form.type.value = rule.type; form.scale.value = rule.scale ?? 1; form.offset.value = rule.offset ?? 0; form.unit.value = rule.unit ?? '';
  form.min.value = rule.min ?? ''; form.max.value = rule.max ?? ''; form.invalid.value = (rule.invalid || []).join(', ');
  form.enum.value = rule.enum ? Object.entries(rule.enum).map(([k, v]) => `${k}=${v}`).join('\n') : ''; form.note.value = rule.note ?? rule.reason ?? '';
  form.official.checked = official;
  preview();
}
function formRule() {
  const data = Object.fromEntries(new FormData(form));
  const names = {};
  for (const line of data.enum.split('\n').map(l => l.trim()).filter(Boolean)) { const [k, ...v] = line.split('='); names[k.trim()] = v.join('=').trim(); }
  return normalizeRule({ ...data, offset: String(data.offset).replace('−', '-'), min: String(data.min).replace('−', '-'), enum: names });
}
function preview() {
  if (!editing) return;
  const { rule, error } = formRule(), box = $('conv-preview');
  if (error) { box.replaceChildren(Object.assign(document.createElement('p'), { className: 'summary', textContent: error })); return; }
  const s = fieldStats(rule, editing.raws);
  const summary = Object.assign(document.createElement('p'), { className: 'summary', textContent: `${s.count} samples · ${statsText(s, rule)}` });
  const table = document.createElement('table');
  table.innerHTML = '<thead><tr><th>Raw value</th><th>Times seen</th><th>Converted</th><th>Check</th></tr></thead>';
  const body = document.createElement('tbody');
  for (const [raw, count] of [...s.distinct.entries()].sort((a, b) => b[1] - a[1]).slice(0, 15)) {
    const d = decodeValue(raw, rule), tr = document.createElement('tr');
    for (const v of [raw, String(count), shownValue(d), d.status === 'out_of_range' ? chip('Out of range', 'bad') : d.status === 'ok' ? chip('OK', 'ok') : chip(d.status.replace('_', ' '), 'muted')]) { const td = document.createElement('td'); if (v instanceof Node) td.append(v); else td.textContent = v; tr.append(td); }
    body.append(tr);
  }
  table.append(body);
  box.replaceChildren(summary, ...(s.count ? [table] : [Object.assign(document.createElement('p'), { textContent: 'No samples for this field yet: allowed devices must send BSTPL packets with vehicle data.' })]));
}
function openConversion(row) {
  editing = row;
  $('conv-title').textContent = `${row.number} · ${row.description}`;
  $('conv-desc').textContent = row.suggestion?.reason ? `Suggestion: ${ruleText(row.suggestion)}. ${row.suggestion.reason}` : 'No suggestion for this field.';
  $('conv-status').textContent = '';
  form.querySelector('button[type=submit]').hidden = !isAdmin();
  $('conv-device').value = sampleDevice;
  fillForm(row.rule, row.status === 'confirmed');
  $('conversion-panel').hidden = false;
  $('conversion-panel').scrollIntoView({ behavior: 'smooth', block: 'start' });
}
form.addEventListener('input', preview);
$('conv-close').onclick = () => { $('conversion-panel').hidden = true; editing = null; };
$('conv-suggest').onclick = () => editing?.suggestion && fillForm(editing.suggestion);
$('conv-baseline').onclick = () => editing && fillForm({ ...editing.baseline, note: '' });
$('conv-samples').onclick = async () => {
  sampleDevice = $('conv-device').value.trim().toUpperCase();
  const name = editing?.name;
  await refresh();
  const row = rows.find(r => r.name === name);
  if (row) { editing = row; preview(); }
};
form.addEventListener('submit', async event => {
  event.preventDefault();
  const { rule, error } = formRule(), status = $('conv-status');
  status.classList.remove('error');
  if (error) { status.textContent = error; status.classList.add('error'); return; }
  try { await send(`conversions/${editing.name}`, 'PUT', { ...rule, status: form.official.checked ? 'confirmed' : 'accepted' }); status.textContent = form.official.checked ? 'Saved as the official method. Live data and packet history now use it.' : 'Saved and accepted. Live data and packet history now use this conversion.'; const name = editing.name; await refresh(); editing = rows.find(r => r.name === name) ?? editing; }
  catch (e) { status.textContent = e.message; status.classList.add('error'); }
});
