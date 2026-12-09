import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { once } from 'node:events';
import { createUsersRouter } from '../src/users.js';
async function setup(t, role) {
  const calls = [];
  const pool = { async query(sql, args) { calls.push({ sql, args }); return { rows: [{ username: args?.[0] || 'admin', role: 'user' }] }; } };
  const app = express(); app.use(express.json());
  app.use((req,res,next) => { req.auth = { role }; next(); });
  app.use('/users', createUsersRouter(pool));
  const server = app.listen(0, '127.0.0.1'); await once(server,'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const request = (body, method='POST') => fetch(`http://127.0.0.1:${server.address().port}/users`, { method, headers:{'content-type':'application/json'}, ...(method==='POST'?{body:JSON.stringify(body)}:{}) });
  return { calls, request };
}
test('non-administrators cannot list or create users, including direct requests', async t => {
 const { calls,request } = await setup(t,'user');
 assert.equal((await request({username:'new',password:'password-123'})).status,403);
 assert.equal((await request(null,'GET')).status,403);
 assert.equal(calls.length,0);
});
test('administrator can create a user; hash stored and no password returned', async t => {
 const { calls,request } = await setup(t,'admin');
 const r=await request({username:'new.user',password:'password-123'});
 assert.equal(r.status,201);const body=await r.json();assert.equal(body.role,'user');assert.equal(body.password_hash,undefined);
 assert.match(calls[0].args[1],/^scrypt:/);assert.notEqual(calls[0].args[1],'password-123');
});
test('invalid passwords, usernames and privilege escalation are rejected', async t => {
 const { calls,request } = await setup(t,'admin');
 for (const body of [{username:'bad name',password:'password-123'},{username:'user',password:'short'},{username:'user',password:'password-123',role:'admin'}]) assert.equal((await request(body)).status,400);
 assert.equal(calls.length,0);
});
