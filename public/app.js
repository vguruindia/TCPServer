const $ = id => document.getElementById(id);
let socket, view = 'connections', stats, rows = [], previous, selected;
const samples = Array(60).fill(0);
const formatBytes = value => { const n = Number(value); if (n < 1024) return `${n} B`; const i = Math.min(3, Math.floor(Math.log(n)/Math.log(1024))); return `${(n/1024**i).toFixed(1)} ${['B','KB','MB','GB'][i]}`; };
const date = value => value ? new Date(value).toLocaleString() : '—';
const payloadAscii = hex => (hex.match(/[0-9a-f]{2}/gi) || []).map(byte => {
  const value = Number.parseInt(byte, 16);
  return value >= 32 && value <= 126 ? String.fromCharCode(value) : '.';
}).join('');
async function api(path, options = {}) {
  const response = await fetch('/api/'+path, { ...options, headers: { 'Content-Type': 'application/json' } });
  const data = await response.json();
  if (!response.ok) { if (response.status === 401 && path !== 'login') showLogin(); throw new Error(data.error || 'Request failed'); }
  return data;
}
function showLogin() { socket?.disconnect(); $('login').hidden = false; $('console').hidden = true; }
function showConsole(user) {
  $('users-nav').hidden = user.role !== 'admin';
  document.querySelector('[data-view=connections]').click();
  $('login').hidden = true; $('console').hidden = false;
  socket?.disconnect(); socket = io();
  socket.on('connect', () => $('live').textContent = '● Live connection');
  socket.on('disconnect', () => $('live').textContent = 'Reconnecting…');
  socket.on('connect_error', () => { $('live').textContent = 'Connection unavailable'; api('me').catch(() => {}); });
  socket.on('stats_update', update);
}
$('login-form').addEventListener('submit', async event => {
  event.preventDefault(); const form = event.currentTarget, button = form.querySelector('button'); button.disabled = true;
  try { const user = await api('login', { method: 'POST', body: JSON.stringify(Object.fromEntries(new FormData(form))) }); form.password.value = ''; $('login-error').textContent = ''; showConsole(user); }
  catch (error) { $('login-error').textContent = error.message; } finally { button.disabled = false; }
});
$('logout').onclick = async () => { try { await api('logout', { method: 'POST' }); showLogin(); } catch (error) { $('notice').textContent = error.message; } };
function update(data) {
  stats = data;
  $('active-count').textContent = data.activeCount.toLocaleString();
  $('capacity').textContent = `${data.maxConnections.toLocaleString()} connection capacity`;
  $('bytes').textContent = formatBytes(data.totalBytesIn);
  const now = Date.now(), rate = previous ? Math.max(0, (data.totalBytesIn-previous.bytes)*1000/(now-previous.time)) : 0;
  previous = { bytes: data.totalBytesIn, time: now };
  $('rate').textContent = formatBytes(Math.round(rate))+'/s';
  $('chunks').textContent = `${data.chunks.toLocaleString()} TCP chunks received`;
  $('uptime').textContent = data.uptime < 60 ? `${data.uptime}s` : data.uptime < 3600 ? `${Math.floor(data.uptime/60)}m` : `${Math.floor(data.uptime/3600)}h ${Math.floor(data.uptime%3600/60)}m`;
  $('errors').textContent = `${data.errors} persistence errors`;
  samples.push(rate); samples.shift();
  const max = Math.max(...samples, 1), points = samples.map((n,i) => `${i*1000/59},${115-n/max*100}`);
  $('line').setAttribute('d', 'M'+points.join(' L'));
  $('area').setAttribute('d', `M0,120 L${points.join(' L')} L1000,120 Z`);
  if (view === 'connections') { rows = data.connections; render(); }
}
const config = {
  users: { title: 'User management', table: 'Console users', caption: 'Manage dashboard access · New accounts have the user role', columns: ['Username','Role','Status','Created at','Last login'] },
  connections: { title: 'Gateway overview', table: 'Active connections', caption: 'Persistent TCP sessions connected to this gateway', columns: ['Socket ID','Remote client','Connected at','Bytes in','Last activity','Action'] },
  sessions: { title: 'Session history', table: 'Recent sessions', caption: 'The latest 100 persisted connections', columns: ['Socket ID','Remote client','Connected at','Bytes in','Disconnected at','Reason'] },
  payloads: { title: 'Payload inspector', table: 'Raw payloads', caption: 'The latest 100 raw TCP chunks shown as hex and ASCII · non-printable bytes appear as dots', columns: ['Socket ID','Received at','Size','Hexadecimal payload','ASCII payload'] }
};
async function refresh() {
  $('notice').textContent = '';
  const requestedView = view;
  try { const result = requestedView === 'connections' ? (await api('stats')).connections : await api(requestedView); if (view !== requestedView) return; rows = result; render(); }
  catch (error) { $('notice').textContent = error.message; }
}
document.querySelectorAll('[data-view]').forEach(button => button.onclick = () => {
  view = button.dataset.view; $('user-create-panel').hidden = view !== 'users'; $('search').placeholder = view === 'users' ? 'Search users…' : 'Search socket or IP…'; rows = []; $('search').value = '';
  document.querySelectorAll('[data-view]').forEach(b => b.classList.toggle('active', b === button));
  $('title').textContent = config[view].title; $('crumb').textContent = button.textContent.trim().slice(2).trim();
  $('table-caption').textContent = config[view].caption; $('traffic-panel').hidden = view !== 'connections';
  $('table-note').textContent = view === 'connections' ? 'Live updates every second' : 'Latest 100 records · Refresh to update';
  render(); refresh();
});
function render() {
  const conf = config[view]; $('table-title').replaceChildren(document.createTextNode(conf.table+' '));
  const count = document.createElement('span'); count.className = 'count'; count.textContent = rows.length; $('table-title').append(count);
  const head = document.createElement('tr'); conf.columns.forEach(label => { const th = document.createElement('th'); th.textContent = label; head.append(th); }); $('table-head').replaceChildren(head);
  const query = $('search').value.toLowerCase();
  const filtered = rows.filter(row => (JSON.stringify(row) + (view === 'payloads' ? payloadAscii(row.payload_hex) : '')).toLowerCase().includes(query));
  $('table-body').replaceChildren();
  for (const row of filtered) {
    const tr = document.createElement('tr');
    const values = view === 'users' ? [row.username, row.role, row.enabled ? 'Enabled' : 'Disabled', date(row.created_at), date(row.last_login_at)] : view === 'connections' ? [row.socketId, `${row.ip}:${row.port}`, date(row.connectedAt), formatBytes(row.bytesIn), date(row.lastActivity)] : view === 'sessions' ? [row.socket_id, `${row.remote_ip}:${row.remote_port}`, date(row.connected_at), formatBytes(row.bytes_received), date(row.disconnected_at), row.disconnect_reason || 'Active'] : [row.socket_id, date(row.received_at), formatBytes(row.payload_size_bytes), row.payload_hex, payloadAscii(row.payload_hex)];
    values.forEach((value, i) => { const td = document.createElement('td'); if (i === 0 && view !== 'users') { td.textContent = value.slice(0,8)+'…'; td.title = value; } else if (view === 'payloads' && (i === 3 || i === 4)) { const code = document.createElement('code'); if (i === 4) code.className = 'ascii-payload'; code.textContent = value; td.append(code); } else td.textContent = value; tr.append(td); });
    if (view === 'connections') { const td = document.createElement('td'), button = document.createElement('button'); button.textContent = 'Disconnect'; button.onclick = () => { selected = row.socketId; $('confirm').showModal(); }; td.append(button); tr.append(td); }
    $('table-body').append(tr);
  }
  $('empty').hidden = filtered.length > 0;
  $('empty').querySelector('h3').textContent = query ? 'No matching records' : view === 'connections' ? 'Waiting for connections' : 'No records yet';
  $('empty').querySelector('p').textContent = query ? 'Try a different socket ID or address.' : view === 'users' ? 'Create an account using the form above.' : 'Connect a device to TCP port 9000 to see activity.';
  $('empty').querySelector('code').hidden = view === 'users';
}
$('cancel-disconnect').onclick = () => $('confirm').close();
$('confirm-disconnect').onclick = async () => { const button = $('confirm-disconnect'); button.disabled = true; try { await api(`connections/${selected}/disconnect`, { method: 'POST' }); $('confirm').close(); await refresh(); } catch (error) { $('confirm').close(); $('notice').textContent = error.message; } finally { button.disabled = false; } };
$('refresh').onclick = refresh; $('search').oninput = render;
api('me').then(showConsole).catch(showLogin);

$('user-create-form').addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.currentTarget, button = form.querySelector('button');
  button.disabled = true; $('user-create-status').textContent = '';
  try {
    const result = await api('users', { method: 'POST', body: JSON.stringify(Object.fromEntries(new FormData(form))) });
    form.reset(); $('user-create-status').textContent = `User ${result.username} created successfully.`;
    await refresh();
  } catch (error) { $('user-create-status').textContent = error.message; }
  finally { form.password.value = ''; button.disabled = false; }
});
