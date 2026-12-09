import net from 'node:net';
// Sends short BSTPL-17IS style frames. Device IDs are SIM00001, SIM00002, …; add them to the
// allowlist (Device allowlist page) to see them accepted when the gateway is in enforce mode.
const count = Number(process.argv[2] || 5);
if (!Number.isInteger(count) || count < 1 || count > 10000) throw new Error('Connection count must be 1–10000');
const sockets = [];
const pad = n => String(n).padStart(2, '0');
function frame(id) {
  const now = new Date();
  const d = `${pad(now.getUTCDate())}${pad(now.getUTCMonth()+1)}${pad(now.getUTCFullYear()%100)}`;
  const t = `${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}`;
  const speed = Math.floor(Math.random()*60);
  return `BSTPL$1,${id},A,${d},${t},17.347904,N,78.515053,E,${speed},0,088,12,27,0,4.19,1,1,0,V8.0.6,0,L}#`;
}
for (let i = 0; i < count; i++) {
 const id = `SIM${String(i+1).padStart(5, '0')}`;
 const socket = net.createConnection({ host: process.env.SIMULATOR_HOST || '127.0.0.1', port: Number(process.env.TCP_PORT || 9000) });
 sockets.push(socket);
 let interval;
 socket.on('connect', () => { console.log(`Device ${id} connected`); const send = () => socket.write(frame(id)); send(); interval = setInterval(send, 2000); });
 socket.on('close', () => { clearInterval(interval); console.log(`Device ${id} closed`); });
 socket.on('error', error => console.error(`Device ${id}: ${error.message}`));
}
process.on('SIGINT', () => { sockets.forEach(socket => socket.destroy()); });
