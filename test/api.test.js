// End-to-end test of the server with 4 socket clients. Run: node test/api.test.js (server must be running on PORT)
const { io: rawIo } = require('socket.io-client');
// route through HTTPS_PROXY when one is set (e.g. sandboxed CI)
const proxyOpts = process.env.HTTPS_PROXY && /^https:/.test(process.env.URL || '') ? { agent: new (require('https-proxy-agent').HttpsProxyAgent)(process.env.HTTPS_PROXY) } : {};
const io = (u, o) => rawIo(u, { ...o, ...proxyOpts });
const URL = process.env.URL || 'http://localhost:3000';
let n = 0;
const assert = (c, m) => { if (!c) { console.error('FAIL:', m); process.exitCode = 1; throw new Error(m); } console.log('ok -', m); n++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function client() {
  const s = io(URL, { transports: ['websocket'], forceNew: true });
  const c = { s, state: null };
  s.on('state', (v) => (c.state = v));
  c.emit = (ev, a) => new Promise((r) => s.emit(ev, a, r));
  c.act = async (a) => { const r = await c.emit('act', a); await sleep(60); return r; };
  c.ok = async (a, m) => { const r = await c.act(a); assert(r && r.ok, `${m || a.type} ${r && r.error ? r.error : ''}`); return r; };
  return c;
}
const total = (c, pid) => c.state.standings.find((r) => r.id === pid).total;

(async () => {
  const [A, B, C, D] = [client(), client(), client(), client()];
  const r = await A.emit('create', { name: 'あ' });
  const code = r.code;
  assert(code && code.length === 5, 'room created');
  for (const [cl, nm] of [[B, 'い'], [C, 'う'], [D, 'え']]) assert((await cl.emit('join', { code, name: nm })).token, `join ${nm}`);
  const E = client();
  assert((await E.emit('join', { code, name: 'お' })).error, 'fifth player rejected');
  await sleep(150);
  const ids = A.state.players.map((p) => p.id);
  const [a, b, c, d] = ids;
  assert(A.state.me.isHost && !B.state.me.isHost, 'host is creator');
  assert((await B.act({ type: 'updateSettings', settings: { name: 'x' } })).error, 'non-host cannot change settings');
  await A.ok({ type: 'startTournament' });
  assert((await A.act({ type: 'updateSettings', settings: { name: 'x' } })).error, 'settings locked after start');

  // ---- physical: rank mode + double push + edit + delete
  await A.ok({ type: 'physOpen', title: 'ダーツ' });
  const open = A.state.entriesOpen[0];
  await B.ok({ type: 'declareDouble', target: { kind: 'physical', id: open.id } }, 'B declares double');
  assert((await B.act({ type: 'declareDouble', target: { kind: 'physical', id: open.id } })).error, 'double push cannot be reused');
  const rq = { type: 'physRecord', id: open.id, title: 'ダーツ', mode: 'rank', ranks: { [a]: 1, [b]: 2, [c]: 3, [d]: 4 }, mult: 1, reqId: 'r1' };
  await A.ok(rq);
  await A.act(rq); // duplicate send
  assert(total(A, a) === 4 && total(A, b) === 6 && total(A, c) === 2 && total(A, d) === 1, 'rank points + double push (B 3x2=6), no double count');
  await A.ok({ type: 'physRecord', title: '会計予想', mode: 'direct', raw: { [a]: -2, [b]: 0, [c]: 5, [d]: 1 }, mult: 2 });
  assert(total(A, c) === 12 && total(A, a) === 0, 'direct mode with x2');
  const ev = A.state.events.find((e) => e.title === '会計予想');
  await A.ok({ type: 'physRecord', id: ev.id, title: '会計予想', mode: 'direct', raw: { [a]: 0, [b]: 0, [c]: 0, [d]: 0 }, mult: 1 }, 'edit entry');
  assert(total(A, c) === 2, 'recomputed after edit');
  await A.ok({ type: 'entryDelete', id: ev.id });
  assert(A.state.events.length === 1, 'deleted');
  assert((await B.act({ type: 'entryDelete', id: A.state.events[0].id })).error, 'non-host cannot delete');

  // ---- 3 long games at once
  await A.ok({ type: 'longStart', types: ['ngword', 'mission', 'target'], minutes: 30, scoring: 'direct' });
  assert(A.state.longs.length === 3, '3 long games running');
  assert((await A.act({ type: 'longStart', types: ['ngaction'], minutes: 15 })).error, '4th long game rejected');
  const ng = (cl) => cl.state.longs.find((l) => l.type === 'ngword');
  assert(ng(A).assign[a] === 'hidden' && typeof ng(A).assign[b].word === 'string', 'NG word: own hidden, others visible');
  const ms = (cl) => cl.state.longs.find((l) => l.type === 'mission');
  assert(ms(A).assign[a].items.length === 3 && ms(A).assign[b] === 'hidden', 'mission: only own visible');
  const tg = (cl) => cl.state.longs.find((l) => l.type === 'target');
  assert(tg(A).assign[a].target !== a && tg(A).assign[b] === 'hidden', 'target: secret, not self');
  const words = ids.map((p) => ng(B).assign[p] === 'hidden' ? ng(A).assign[p].word : ng(B).assign[p].word);
  assert(new Set(words).size === 4, 'NG words distinct');

  // short game while long games run
  await B.ok({ type: 'shortOpen', game: 'betrayal', rounds: 1 });
  await C.ok({ type: 'declareDouble', target: { kind: 'short', id: C.state.short.id } }, 'C double on short');
  await B.ok({ type: 'shortStart' });
  const sub = async (cl, v) => cl.ok({ type: 'shortAct', op: 'submit', round: 1, value: v }, 'submit');
  await sub(A, '協力'); await sub(B, '協力'); await sub(C, '裏切り');
  assert(A.state.short.state.mySub === '協力' && B.state.short.state.history.length === 0, 'no reveal before all submit');
  assert((await C.act({ type: 'shortAct', op: 'submit', round: 1, value: '協力' })).error, 'double submit blocked');
  await sub(D, '協力');
  assert(A.state.short.state.history[0].points[c] === 5, 'betrayal scoring (1 traitor +5)');
  await A.ok({ type: 'shortAct', op: 'next', round: 1 }, 'next');
  assert(A.state.short.phase === 'result', 'result phase');
  const before = total(A, c);
  await A.ok({ type: 'shortConfirm' });
  assert(total(A, c) === before + 8, 'C rank1 4pt x2 double = 8');

  // physical while long games run, then a violation report
  await A.ok({ type: 'physRecord', title: 'ボウリング', mode: 'rank', ranks: { [a]: 4, [b]: 3, [c]: 2, [d]: 1 } });
  await A.ok({ type: 'longAct', lgId: ng(A).id, op: 'report', kind: 'violation', subject: b }, 'violation report');
  assert((await C.act({ type: 'longAct', lgId: ng(A).id, op: 'report', kind: 'violation', subject: b })).error, 'duplicate pending report blocked');
  const rep = ng(A).reports[0];
  const tb = total(A, b);
  await C.ok({ type: 'longAct', lgId: ng(A).id, op: 'vote', reportId: rep.id, yes: true });
  await D.ok({ type: 'longAct', lgId: ng(A).id, op: 'vote', reportId: rep.id, yes: true });
  assert(ng(A).reports[0].status === 'approved' && total(A, b) === tb - 1, 'violation approved: -1 direct');
  await B.ok({ type: 'useCard', lgId: ng(A).id, reportId: rep.id }, 'rescue card');
  assert(total(A, b) === tb, 'card cancels penalty');
  // mission achieve, then host revokes
  await C.ok({ type: 'longAct', lgId: ms(C).id, op: 'report', kind: 'achieve', index: 0 }, 'mission claim');
  const mr = ms(A).reports[0];
  assert(mr.detail.text === ms(C).assign[c].items[0], 'claim reveals mission text for judging');
  const tc = total(A, c);
  await A.ok({ type: 'longAct', lgId: ms(A).id, op: 'vote', reportId: mr.id, yes: true });
  await B.ok({ type: 'longAct', lgId: ms(A).id, op: 'vote', reportId: mr.id, yes: true });
  assert(total(A, c) === tc + 2, 'mission +2');
  assert((await C.act({ type: 'longAct', lgId: ms(C).id, op: 'report', kind: 'achieve', index: 0 })).error, 'same mission cannot be claimed twice');
  await A.ok({ type: 'longAct', lgId: ms(A).id, op: 'cancelReport', reportId: mr.id }, 'host revokes');
  assert(total(A, c) === tc, 'revoked');
  // end & finalize target game (rank mode? it is direct) and cancel mission
  await A.ok({ type: 'longEnd', lgId: tg(A).id });
  assert(tg(B).assign[a] !== 'hidden', 'secrets revealed after end');
  await A.ok({ type: 'longFinalize', lgId: tg(A).id });
  await A.ok({ type: 'longCancel', lgId: ms(A).id });
  await A.ok({ type: 'longStart', types: ['ngaction', 'hidden'], minutes: null, scoring: 'rank' }, 'add long games later');
  const hd = (cl) => cl.state.longs.find((l) => l.type === 'hidden' && l.status === 'running');
  await A.ok({ type: 'longAct', lgId: hd(A).id, op: 'report', kind: 'expose', subject: b, guess: 'x' }, 'expose');
  const er = hd(B).reports[0];
  assert(er.voters.length === 1 && er.voters[0] === b, 'expose judged by subject');
  await B.ok({ type: 'longAct', lgId: hd(B).id, op: 'vote', reportId: er.id, yes: true });
  assert(hd(A).exposed[b], 'exposed');

  // ---- short games quick run of each type
  for (const g of ['giri', 'auction', 'lastcard', 'minority', 'synchro']) {
    await A.ok({ type: 'shortOpen', game: g, rounds: 3 }, `open ${g}`);
    await A.ok({ type: 'shortStart' });
    for (let round = 1; A.state.short.phase === 'playing'; round++) {
      for (const [i, cl] of [A, B, C, D].entries()) {
        const inp = cl.state.short.state.input;
        const v = inp.kind === 'number' ? Math.min(inp.max, 10 + i * 7) : inp.kind === 'card' ? inp.options[0] : inp.kind === 'choice' ? inp.options[i % 2] : (i < 2 ? 'りんご' : 'リンゴ');
        await cl.ok({ type: 'shortAct', op: 'submit', round, value: v }, `${g} r${round}`);
      }
      await A.act({ type: 'shortAct', op: 'next', round });
    }
    assert(A.state.short.phase === 'result' && A.state.short.ranking, `${g} result`);
    if (g === 'synchro') assert(A.state.short.ranking.scores[a] === 9, 'synchro kana normalisation (3 others x3 rounds)');
    await A.ok({ type: 'shortConfirm' });
  }
  // dice
  await A.ok({ type: 'shortOpen', game: 'dice', rounds: 1 }); await A.ok({ type: 'shortStart' });
  for (const cl of [A, B, C, D]) { await cl.ok({ type: 'shortAct', op: 'roll' }, 'roll'); if (!cl.state.short.state.cur[cl.state.me.id].done) await cl.ok({ type: 'shortAct', op: 'stop' }, 'stop'); }
  await A.act({ type: 'shortAct', op: 'next', round: 1 });
  await A.ok({ type: 'shortConfirm' }, 'dice confirm');
  // russian
  await A.ok({ type: 'shortOpen', game: 'russian', rounds: 1 }); await A.ok({ type: 'shortStart' });
  for (let t = 0; t < 4; t++) {
    const turn = A.state.short.state.order[A.state.short.state.turn];
    const cl = [A, B, C, D][ids.indexOf(turn)];
    await cl.ok(t % 2 ? { type: 'shortAct', op: 'keep' } : { type: 'shortAct', op: 'swap', target: ids.find((x) => x !== turn) }, 'russian turn');
  }
  assert(A.state.short.state.history[0].loser, 'russian reveal');
  await A.act({ type: 'shortAct', op: 'next', round: 1 }); await A.ok({ type: 'shortConfirm' });
  // chicken
  await A.ok({ type: 'shortOpen', game: 'chicken', rounds: 1 }); await A.ok({ type: 'shortStart' });
  assert(A.state.short.state.mine.cards.length === 1 && !A.state.short.state.others[b].cards, 'chicken: others hidden');
  for (const cl of [A, B, C, D]) await cl.ok({ type: 'shortAct', op: 'stop' });
  await A.act({ type: 'shortAct', op: 'next', round: 1 }); await A.ok({ type: 'shortConfirm' });
  // reaction
  await A.ok({ type: 'shortOpen', game: 'reaction', rounds: 1 }); await A.ok({ type: 'shortStart' });
  await A.ok({ type: 'shortAct', op: 'press', round: 1 }, 'flying press');
  for (let i = 0; i < 80 && A.state.short.state.phase === 'wait'; i++) await sleep(100);
  for (const [i, cl] of [B, C, D].entries()) await cl.ok({ type: 'shortAct', op: 'press', round: 1, ms: 200 + i * 10 });
  const h = A.state.short.state.history[0];
  assert(h.res[a].foul && h.winner === b, 'reaction: flying is foul, fastest wins');
  await A.act({ type: 'shortAct', op: 'next', round: 1 }); await A.ok({ type: 'shortConfirm' });
  // memory
  await A.ok({ type: 'shortOpen', game: 'memory', rounds: 1 }); await A.ok({ type: 'shortStart' });
  const digits = A.state.short.state.digits;
  assert(digits && digits.length === 4, 'memory shows digits');
  for (let i = 0; i < 60 && A.state.short.state.phase === 'show'; i++) await sleep(100);
  assert(A.state.short.state.digits === null, 'digits hidden in input phase');
  for (const cl of [A, B, C, D]) await cl.ok({ type: 'shortAct', op: 'submit', round: 1, value: cl === A ? digits : '0' });
  await A.act({ type: 'shortAct', op: 'next', round: 1 });
  assert(A.state.short.ranking.ranks[a] === 1, 'memory correct ranks first');
  await A.ok({ type: 'shortConfirm' });
  // clock + abort
  await A.ok({ type: 'shortOpen', game: 'clock', rounds: 1 }); await A.ok({ type: 'shortStart' });
  await A.ok({ type: 'shortAct', op: 'submit', round: 1, ms: 5000 });
  const cnt = A.state.events.length;
  await A.ok({ type: 'shortAbort' });
  assert(!A.state.short && A.state.events.length === cnt, 'aborted game gives no points');
  // roulette
  await A.ok({ type: 'shortOpen', game: 'roulette' }); await A.ok({ type: 'shortStart' });
  assert(A.state.short.phase === 'result', 'roulette instant');
  await A.ok({ type: 'shortRematch' }, 'rematch'); await A.ok({ type: 'shortConfirm' });

  // ---- chance x3
  await A.ok({ type: 'shortOpen', game: 'roulette' });
  await D.act({ type: 'declareDouble', target: { kind: 'short', id: A.state.short.id } });
  await A.ok({ type: 'activateChance', target: { kind: 'short', id: A.state.short.id } }, 'chance');
  assert(A.state.short.mult === 3 && A.state.short.doubles.length === 0, 'chance refunds double (no stacking)');
  assert(D.state.rescue.doubleLeft === 1, 'D double refunded');
  await A.ok({ type: 'shortStart' });
  const rk = A.state.short.ranking.ranks;
  const t0 = Object.fromEntries(ids.map((p) => [p, total(A, p)]));
  await A.ok({ type: 'shortConfirm' });
  assert(ids.every((p) => total(A, p) === t0[p] + [4, 3, 2, 1][rk[p] - 1] * 3), 'x3 applied');
  assert((await A.act({ type: 'activateChance', target: { kind: 'physical', id: 'x' } })).error, 'chance only once');

  // ---- gekokujo (manual win by 4th)
  let sorted = A.state.standings.slice().sort((x, y) => y.total - x.total);
  if (sorted[2].total === sorted[3].total) { await A.ok({ type: 'physRecord', title: '調整', mode: 'direct', raw: { [sorted[3].id]: -1 } }); sorted = A.state.standings.slice().sort((x, y) => y.total - x.total); }
  const p3 = sorted[2], p4 = sorted[3];
  await A.ok({ type: 'gekokujo', manualWinner: p4.id, title: 'じゃんけん' }, 'gekokujo');
  assert(total(A, p4.id) === p3.total && total(A, p3.id) === p4.total, 'gekokujo swap totals');
  assert((await A.act({ type: 'gekokujo', manualWinner: p4.id })).error, 'gekokujo only once');

  // ---- reconnect / PIN rejoin
  const pinB = B.state.me.pin;
  B.s.disconnect(); await sleep(200);
  assert(!A.state.players.find((p) => p.id === b).online, 'offline shown');
  const B2 = client();
  assert((await B2.emit('join', { code, name: 'い' })).needPin, 'name taken needs PIN');
  const rj = await B2.emit('join', { code, name: 'い', pin: pinB });
  await sleep(150);
  assert(rj.token && B2.state.me.id === b, 'rejoin with PIN restores player');
  const B3 = client();
  assert((await B3.emit('hello', { code, token: rj.token })).ok, 'token reconnect');

  // ---- finish
  assert((await A.act({ type: 'finish' })).error, 'finish requires decision when games running');
  await A.ok({ type: 'finish', mode: 'finalize' });
  assert(A.state.room.phase === 'finale' && A.state.longs.every((l) => l.status === 'final' || l.status === 'cancelled'), 'longs finalized at finish');
  const F = A.state.finale;
  console.log('finale:', F.stage, F.reason);
  if (F.stage !== 'done') await A.ok({ type: 'finaleManual', loser: F.participants[F.participants.length - 1], title: 'じゃんけん' });
  await A.ok({ type: 'announce' });
  assert(A.state.final && A.state.final.rows[A.state.final.rows.length - 1].id === A.state.final.loser, 'loser listed last');
  await A.ok({ type: 'resetTournament' });
  assert(A.state.events.length === 0 && A.state.room.phase === 'lobby' && A.state.players.length === 4, 'reset keeps players, clears scores');
  console.log(`\nALL ${n} CHECKS PASSED`);
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
