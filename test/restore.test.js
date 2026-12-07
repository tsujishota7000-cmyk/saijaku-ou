// Server restart with an empty disk: room is rebuilt from the encrypted snapshot a phone kept. Also checks long-game timer auto-end.
const { io } = require('socket.io-client');
const { spawn } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ok = (c, m) => { if (!c) { console.error('FAIL', m); process.exit(1); } console.log('ok -', m); };
const PORT = 3200, URL = `http://localhost:${PORT}`;
const start = (dir) => { const p = spawn('node', ['server/index.js'], { env: { ...process.env, PORT, DATA_DIR: dir, SNAPSHOT_KEY: 'test-key' } }); p.stderr.on('data', (d) => console.log('srv:', String(d))); p.stdout.on('data', (d) => console.log('srv:', String(d).trim())); return p; };
const cl = () => { const s = io(URL, { transports: ['websocket'], forceNew: true }); const c = { s, st: null, snap: null }; s.on('state', (v) => (c.st = v)); s.on('snap', (m) => (c.snap = m)); c.e = (ev, a) => new Promise((r) => s.emit(ev, a, r)); return c; };
(async () => {
  const d1 = fs.mkdtempSync(path.join(os.tmpdir(), 'sj'));
  let srv = start(d1); await sleep(800);
  const cs = [cl(), cl(), cl(), cl()];
  const { code, token } = await cs[0].e('create', { name: 'A' });
  for (const [i, c] of cs.slice(1).entries()) await c.e('join', { code, name: 'P' + i });
  await sleep(200);
  await cs[0].e('act', { type: 'startTournament' });
  await cs[0].e('act', { type: 'longStart', types: ['ngword'], minutes: 0.05 });
  await cs[0].e('act', { type: 'physRecord', title: 'ダーツ', mode: 'direct', raw: { [cs[0].st.me.id]: 7 } });
  await sleep(4500);
  ok(cs[0].st.longs[0].status === 'judging', 'long game auto-ended by server timer');
  ok(cs[0].snap && cs[0].snap.snap.length > 100, 'phone received encrypted snapshot');
  ok(!cs[0].snap.snap.includes('ダーツ') && !Buffer.from(cs[0].snap.snap, 'base64').toString().includes('word'), 'snapshot is not readable');
  const snap = cs[0].snap;
  srv.kill('SIGKILL'); cs.forEach((c) => c.s.close());
  const d2 = fs.mkdtempSync(path.join(os.tmpdir(), 'sj')); // fresh empty disk
  srv = start(d2); await sleep(1500);
  const c = cl(); await sleep(200);
  const h0 = await c.e('hello', { code, token }); console.log(h0); ok(h0.noRoom, 'room missing after restart with empty disk');
  ok((await c.e('restore', { code, snap: snap.snap })).ok, 'restore accepted');
  ok((await c.e('restore', { code, snap: snap.snap })).already, 'second restore ignored (already present)');
  ok((await c.e('restore', { code, snap: 'AAAA' + snap.snap.slice(4) })).error, 'tampered snapshot rejected');
  ok((await c.e('hello', { code, token })).ok, 'rejoin with token');
  await sleep(200);
  ok(c.st.standings.find((r) => r.id === c.st.me.id).total === 7 && c.st.longs.length === 1, 'scores and long games restored');
  const bad = cl(); await sleep(100);
  ok((await bad.e('restore', { code: 'ZZZZZ', snap: 'Zm9v' })).error, 'forged snapshot rejected');
  srv.kill(); process.exit(0);
})();
