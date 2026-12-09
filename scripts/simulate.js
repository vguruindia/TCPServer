import net from 'node:net';
const count = Number(process.argv[2] || 5);
if (!Number.isInteger(count) || count < 1 || count > 10000) throw new Error('Connection count must be 1–10000');
const sockets = [];
for (let i = 0; i < count; i++) {
 const socket = net.createConnection({ host: process.env.SIMULATOR_HOST || '127.0.0.1', port: Number(process.env.TCP_PORT || 9000) });
 sockets.push(socket);
 let interval;
 socket.on('connect', () => { console.log(`Device ${i+1} connected`); const send = () => socket.write(JSON.stringify({ device: `demo-${i+1}`, timestamp: new Date().toISOString(), temperature: +(22+Math.random()*8).toFixed(1) })+'\n'); send(); interval = setInterval(send, 2000); });
 socket.on('close', () => clearInterval(interval));
 socket.on('error', error => console.error(`Device ${i+1}: ${error.message}`));
}
process.on('SIGINT', () => { sockets.forEach(socket => socket.destroy()); });
