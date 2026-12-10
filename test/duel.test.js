// 下剋上 / 敗者復活戦 played as mini-games (host spectates and advances rounds).
const { io: rawIo } = require('socket.io-client');
// route through HTTPS_PROXY when one is set (e.g. sandboxed CI)
const proxyOpts = process.env.HTTPS_PROXY && /^https:/.test(process.env.URL || '') ? { agent: new (require('https-proxy-agent').HttpsProxyAgent)(process.env.HTTPS_PROXY) } : {};
const io = (u, o) => rawIo(u, { ...o, ...proxyOpts });
const URL = process.env.URL || 'http://localhost:3000';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ok = (c, m) => { console.log(c ? 'ok -' : 'FAIL -', m); if (!c) process.exitCode = 1; };
const cl = () => { const s = io(URL, { transports: ['websocket'], forceNew: true }); const c = { s }; s.on('state', (v) => (c.st = v)); c.e = (ev, a) => new Promise((r) => s.emit(ev, a, r)); c.a = async (a) => { const r = await c.e('act', a); await sleep(80); return r; }; return c; };
(async () => {
  const cs = [cl(), cl(), cl(), cl()];
  const { code } = await cs[0].e('create', { name: 'A' });
  for (let i = 1; i < 4; i++) await cs[i].e('join', { code, name: 'P' + i });
  await sleep(200); const A = cs[0]; await A.a({ type: 'startTournament' });
  const ids = A.st.players.map((p) => p.id);
  const byId = (id) => cs[ids.indexOf(id)];
  const t = (id) => A.st.standings.find((r) => r.id === id).total;
  await A.a({ type: 'physRecord', title: 'x', mode: 'direct', raw: { [ids[0]]: 10, [ids[1]]: 8, [ids[2]]: 6, [ids[3]]: 2 } });
  // tie in a duel must not be confirmable
  await A.a({ type: 'gekokujo', game: 'giri', rounds: 1 }); await A.a({ type: 'shortStart' });
  await byId(ids[3]).a({ type: 'shortAct', op: 'submit', round: 1, value: 50 });
  await byId(ids[2]).a({ type: 'shortAct', op: 'submit', round: 1, value: 50 });
  ok((await A.a({ type: 'shortAct', op: 'next', round: 1 })).ok, 'spectating host can advance round');
  ok(!!(await A.a({ type: 'shortConfirm' })).error, 'tied duel cannot be confirmed');
  ok((await A.a({ type: 'shortRematch' })).ok, 'rematch');
  await byId(ids[3]).a({ type: 'shortAct', op: 'submit', round: 1, value: 90 });
  await byId(ids[2]).a({ type: 'shortAct', op: 'submit', round: 1, value: 50 });
  await A.a({ type: 'shortAct', op: 'next', round: 1 }); await A.a({ type: 'shortConfirm' });
  ok(t(ids[3]) === 6 && t(ids[2]) === 2, '下剋上 won by 4th via mini-game swaps totals');
  ok(!!(await A.a({ type: 'shortAct', op: 'submit', round: 1, value: 1 })).error, 'non-participant cannot submit');
  // revival: 3rd/4th within 5pt
  await A.a({ type: 'finish' });
  ok(A.st.finale && A.st.finale.stage === 'revival', 'revival triggered: ' + (A.st.finale && A.st.finale.reason));
  await A.a({ type: 'finaleDuel', game: 'giri', rounds: 1 }); await A.a({ type: 'shortStart' });
  const [f3, f4] = A.st.finale.participants;
  await byId(f3).a({ type: 'shortAct', op: 'submit', round: 1, value: 10 });
  await byId(f4).a({ type: 'shortAct', op: 'submit', round: 1, value: 20 });
  await A.a({ type: 'shortAct', op: 'next', round: 1 }); await A.a({ type: 'shortConfirm' });
  ok(A.st.finale.stage === 'done' && A.st.finale.loser === f3, 'revival: loser becomes 最弱王 — ' + A.st.finale.reason);
  await A.a({ type: 'announce' });
  ok(A.st.final.rows[3].id === f3, 'final ranking puts 最弱王 last');
  process.exit();
})();
