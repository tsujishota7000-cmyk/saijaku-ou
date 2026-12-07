'use strict';
const { rid, randInt, pick, shuffle, fail, rankScores } = require('./util');
const short = require('./short');
const long = require('./long');
const topics = require('./topics');

const DEFAULT_SETTINGS = () => ({
  name: '第2回 最弱王決定戦2026',
  subtitle: '壮絶なる着ぐるみを賭けた戦い',
  date: '2026-12-30',
  penalty: '総合最下位者は着ぐるみで帰宅',
  playerCount: 4,
  rankPoints: [4, 3, 2, 1],
  maxLong: 3,
  rescue: {
    double: { on: true, count: 1 },
    gekokujo: { on: true, count: 1 },
    chance: { on: true, count: 1, mult: 3, minEvents: 0 },
    card: { on: true, count: 1 },
    revival: { on: true, threshold: 5 },
  },
});

function newRoom(code) {
  return {
    code, createdAt: Date.now(), hostId: null, phase: 'lobby', settings: DEFAULT_SETTINGS(),
    players: [], ...freshTournament(), processed: {}, v: 0,
  };
}
function freshTournament() {
  return {
    entries: [], short: null, longs: [], finale: null, final: null,
    rescue: { declarations: [], used: {}, gekokujoCount: 0, chanceCount: 0, history: [] },
    usedTopics: {}, usedPlayerTopics: {}, log: [], startedAt: null,
  };
}

const addLog = (room, text) => { room.log.push({ at: Date.now(), text }); if (room.log.length > 300) room.log.shift(); };
const pname = (room, id) => (room.players.find((p) => p.id === id) || {}).name || '?';
const ids = (room) => room.players.map((p) => p.id);
const rescueHist = (room, type, pid, text) => { room.rescue.history.push({ at: Date.now(), type, pid, text }); addLog(room, `【救済】${text}`); };
const usedCount = (room, type, pid) => ((room.rescue.used[type] || {})[pid] || 0);
const incUsed = (room, type, pid, d = 1) => { room.rescue.used[type] = room.rescue.used[type] || {}; room.rescue.used[type][pid] = Math.max(0, usedCount(room, type, pid) + d); };

// ---------- scoring ----------
function entryPoints(room, e) {
  const out = {};
  if (e.kind === 'duel' || e.kind === 'swap' || e.status === 'open') return out;
  const rp = room.settings.rankPoints;
  for (const p of e.participants || []) {
    let base;
    if (e.base) base = e.base[p] || 0;
    else if (e.mode === 'direct') base = Number((e.raw || {})[p] || 0);
    else base = e.ranks && e.ranks[p] ? rp[e.ranks[p] - 1] ?? 0 : 0;
    let v = base * (e.mult || 1);
    if ((e.doubles || []).includes(p)) v *= 2;
    out[p] = Math.round(v * 100) / 100;
  }
  return out;
}

function allEntries(room) {
  const list = room.entries.filter((e) => e.status !== 'open').slice();
  for (const lg of room.longs) list.push(...long.derivedEntries(room, lg));
  return list.sort((a, b) => a.at - b.at);
}

function computeStandings(room) {
  const P = ids(room);
  const total = Object.fromEntries(P.map((p) => [p, 0]));
  const count = Object.fromEntries(P.map((p) => [p, 0]));
  const events = [];
  for (const e of allEntries(room)) {
    if (e.kind === 'swap') {
      const ta = total[e.a], tb = total[e.b];
      total[e.a] = tb; total[e.b] = ta;
      events.push({ id: e.id, kind: e.kind, title: e.title, at: e.at, points: { [e.a]: tb - ta, [e.b]: ta - tb }, swap: [e.a, e.b] });
      continue;
    }
    const pts = entryPoints(room, e);
    for (const p in pts) if (p in total) total[p] = Math.round((total[p] + pts[p]) * 100) / 100;
    if (e.kind !== 'duel' && !(e.kind === 'long' && e.base)) (e.participants || []).forEach((p) => { if (p in count) count[p]++; });
    events.push({ id: e.id, kind: e.kind, title: e.title, at: e.at, points: pts, ranks: e.ranks || null, mult: e.mult || 1, doubles: e.doubles || [], note: e.note || '', mode: e.mode || null, raw: e.raw || null, scores: e.scores || null, purpose: e.purpose || null, winner: e.winner || null });
  }
  // long games in direct mode count as one competition each
  for (const lg of room.longs) if (lg.status !== 'cancelled' && lg.scoring === 'direct') P.forEach((p) => count[p]++);
  const ranks = rankScores(total, P, true);
  const rows = P.map((p) => ({ id: p, name: pname(room, p), total: total[p], rank: ranks[p], count: count[p] })).sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name));
  return { rows, events };
}

// ---------- helpers ----------
function requireHost(room, pid) { if (room.hostId !== pid) fail('代表者のみ操作できます'); }
function requireRunning(room) { if (room.phase !== 'running') fail(room.phase === 'lobby' ? '大会がまだ開始されていません' : '大会は終了処理中です'); }
const clampRounds = (gm, r) => (gm.rounds ? Math.max(gm.rounds.min, Math.min(gm.rounds.max, Number(r) || gm.rounds.def)) : 1);

function makeApi(room, ctx) {
  return {
    now: () => Date.now(),
    schedule: (ms, fn) => ctx.schedule(room, ms, fn),
    topic: (kind) => {
      const pool = topics[kind];
      room.usedTopics[kind] = room.usedTopics[kind] || [];
      let free = pool.map((_, i) => i).filter((i) => !room.usedTopics[kind].includes(i));
      if (!free.length) { room.usedTopics[kind] = []; free = pool.map((_, i) => i); }
      const i = pick(free);
      room.usedTopics[kind].push(i);
      return pool[i];
    },
  };
}

function openShort(room, pid, type, rounds, purpose, participants, ctx) {
  const gm = short.games[type] || fail('不明なゲーム');
  if (room.short) fail('別の短時間ゲームが進行中です');
  const parts = participants || ids(room);
  if (parts.length < gm.minP || parts.length > gm.maxP) fail(`${gm.name}は${gm.minP}〜${gm.maxP}人用です`);
  room.short = { id: rid(), type, name: gm.name, rounds: clampRounds(gm, rounds), participants: parts, phase: 'rules', state: null, purpose: purpose || 'normal', mult: 1, openedBy: pid, ranking: null };
  addLog(room, `短時間ゲーム「${gm.name}」を準備`);
}

function startShort(room, ctx) {
  const g = room.short;
  const gm = short.games[g.type];
  g.phase = 'playing';
  g.startedAt = Date.now();
  g.state = gm.create(g, makeApi(room, ctx));
  checkShortDone(room);
}

function checkShortDone(room) {
  const g = room.short;
  if (!g || g.phase !== 'playing' || !g.state.finished) return;
  const f = g.state.final;
  g.ranking = { ranks: rankScores(f.scores, g.participants, f.higherBetter, f.tiebreak || null), scores: f.scores, display: f.display || null };
  g.phase = 'result';
}

function declsFor(room, kind, id) { return room.rescue.declarations.filter((d) => d.status === 'pending' && d.target.kind === kind && d.target.id === id); }
function refundDecls(room, kind, id, why) {
  for (const d of declsFor(room, kind, id)) { d.status = 'cancelled'; incUsed(room, 'double', d.pid, -1); rescueHist(room, 'double', d.pid, `${pname(room, d.pid)}の倍プッシュを返却（${why}）`); }
}

function standingsPositions(room) {
  const { rows } = computeStandings(room);
  const sorted = rows.slice().sort((a, b) => b.total - a.total);
  return sorted;
}

// ---------- action dispatcher ----------
function handle(room, pid, a, ctx) {
  const me = room.players.find((p) => p.id === pid) || fail('参加者ではありません');
  const isHost = room.hostId === pid;
  const S = room.settings;
  switch (a.type) {
    // ----- room / settings -----
    case 'updateSettings': {
      requireHost(room, pid);
      if (room.phase !== 'lobby') fail('大会開始後は設定を変更できません');
      const s = a.settings || {};
      for (const k of ['name', 'subtitle', 'date', 'penalty']) if (typeof s[k] === 'string') S[k] = s[k].slice(0, 60);
      if (s.playerCount) S.playerCount = Math.max(2, Math.min(8, Number(s.playerCount) || 4));
      if (Array.isArray(s.rankPoints)) S.rankPoints = s.rankPoints.slice(0, 8).map((x) => Number(x) || 0);
      while (S.rankPoints.length < S.playerCount) S.rankPoints.push(0);
      if (s.maxLong) S.maxLong = Math.max(1, Math.min(3, Number(s.maxLong) || 3));
      if (s.rescue) {
        for (const k of Object.keys(S.rescue)) {
          const src = s.rescue[k]; if (!src) continue;
          for (const f of Object.keys(S.rescue[k])) {
            if (src[f] === undefined) continue;
            S.rescue[k][f] = f === 'on' ? !!src[f] : Math.max(0, Number(src[f]) || 0);
          }
        }
      }
      return { log: '大会設定を更新' };
    }
    case 'startTournament': {
      requireHost(room, pid);
      if (room.phase !== 'lobby') fail('既に開始しています');
      if (room.players.length !== S.playerCount) fail(`参加人数が${S.playerCount}人ではありません（現在${room.players.length}人）`);
      room.phase = 'running'; room.startedAt = Date.now();
      return { log: `大会開始！設定を確定しました` };
    }
    case 'resetTournament': {
      requireHost(room, pid);
      if (room.short && room.short.state) ctx.clearTimers(room);
      Object.assign(room, freshTournament());
      room.phase = 'lobby';
      return { log: '新しい大会を準備（得点リセット）' };
    }
    case 'transferHost': {
      requireHost(room, pid);
      if (!ids(room).includes(a.to)) fail('参加者を選んでください');
      room.hostId = a.to;
      return { log: `代表者を${pname(room, a.to)}に変更` };
    }
    case 'claimHost': {
      const host = room.players.find((p) => p.id === room.hostId);
      if (host && ctx.isOnline(room, host.id)) fail('代表者が接続中のため変更できません');
      room.hostId = pid;
      return { log: `${me.name}が代表者を引き継ぎ` };
    }
    case 'kick': {
      requireHost(room, pid);
      if (room.phase !== 'lobby') fail('大会開始後は退出させられません');
      if (a.pid === pid) fail('自分は退出させられません');
      room.players = room.players.filter((p) => p.id !== a.pid);
      return { log: '参加者を退出させました' };
    }

    // ----- short games -----
    case 'shortOpen': {
      requireRunning(room);
      openShort(room, pid, a.game, a.rounds, 'normal', null, ctx);
      return {};
    }
    case 'shortRandom': {
      requireRunning(room);
      const n = room.players.length;
      const ok = short.catalog.filter((g) => g.minP <= n && g.maxP >= n);
      const gm = pick(ok);
      openShort(room, pid, gm.id, null, 'normal', null, ctx);
      return { log: `ランダム選択 →「${gm.name}」` };
    }
    case 'shortRounds': {
      const g = room.short || fail('ゲームがありません');
      if (g.phase !== 'rules') fail('開始後は変更できません');
      g.rounds = clampRounds(short.games[g.type], a.rounds);
      return {};
    }
    case 'shortStart': {
      const g = room.short || fail('ゲームがありません');
      if (g.phase !== 'rules') return {};
      if (!g.participants.includes(pid) && !isHost) fail('参加者のみ開始できます');
      startShort(room, ctx);
      return { log: `「${g.name}」開始` };
    }
    case 'shortAct': {
      const g = room.short || fail('ゲームがありません');
      if (g.phase !== 'playing') fail('ゲームは進行中ではありません');
      if (!g.participants.includes(pid) && !(isHost && a.op === 'next')) fail('このゲームの参加者ではありません');
      short.games[g.type].act(g, pid, a, makeApi(room, ctx));
      checkShortDone(room);
      return {};
    }
    case 'shortAbort': {
      const g = room.short || fail('ゲームがありません');
      if (!isHost && g.openedBy !== pid) fail('代表者か開始した人のみ中止できます');
      ctx.clearTimers(room);
      refundDecls(room, 'short', g.id, '競技中止');
      if (g.chance) { room.rescue.chanceCount = Math.max(0, room.rescue.chanceCount - 1); rescueHist(room, 'chance', pid, '逆転チャンスを返却（競技中止）'); }
      room.short = null;
      return { log: `「${g.name}」を中止（得点なし）` };
    }
    case 'shortRematch': {
      const g = room.short || fail('ゲームがありません');
      if (g.phase !== 'result') fail('結果表示中のみ再戦できます');
      if (!g.participants.includes(pid) && !isHost) fail('参加者のみ操作できます');
      ctx.clearTimers(room);
      const old = g;
      room.short = null;
      openShort(room, pid, old.type, old.rounds, old.purpose, old.participants, ctx);
      const ng = room.short;
      ng.mult = old.mult; ng.chance = old.chance; ng.openedBy = old.openedBy; ng.duel = old.duel;
      for (const d of declsFor(room, 'short', old.id)) d.target.id = ng.id;
      startShort(room, ctx);
      return { log: `「${old.name}」を再戦` };
    }
    case 'shortConfirm': {
      const g = room.short || fail('ゲームがありません');
      if (g.phase !== 'result') return {};
      if (!g.participants.includes(pid) && !isHost) fail('参加者のみ確定できます');
      const R = g.ranking;
      const now = Date.now();
      if (g.purpose === 'normal') {
        const ds = declsFor(room, 'short', g.id);
        ds.forEach((d) => (d.status = 'applied'));
        room.entries.push({ id: g.id, kind: 'short', at: now, title: g.name, gameType: g.type, participants: g.participants, ranks: R.ranks, scores: R.scores, display: R.display, mult: g.mult, doubles: ds.map((d) => d.pid), purpose: 'normal' });
        room.short = null;
        return { log: `「${g.name}」結果確定` };
      }
      // duels
      const worst = Math.max(...g.participants.map((p) => R.ranks[p]));
      const losers = g.participants.filter((p) => R.ranks[p] === worst);
      if (losers.length !== 1) fail('同順位のため決着がつきません。再戦してください');
      const winner = g.participants.find((p) => p !== losers[0] && R.ranks[p] === 1) || g.participants.find((p) => p !== losers[0]);
      room.entries.push({ id: g.id, kind: 'duel', at: now, title: `${g.name}（${purposeLabel(g.purpose)}）`, participants: g.participants, ranks: R.ranks, scores: R.scores, purpose: g.purpose, winner, display: R.display });
      room.short = null;
      resolveDuel(room, g.purpose, g.duel, winner, losers[0]);
      return {};
    }

    // ----- rescue -----
    case 'declareDouble': {
      requireRunning(room);
      if (!S.rescue.double.on) fail('倍プッシュはOFFです');
      if (usedCount(room, 'double', pid) >= S.rescue.double.count) fail('倍プッシュは使用済みです');
      const t = resolveTarget(room, a.target);
      if (t.kind === 'short' && !t.obj.participants.includes(pid)) fail('このゲームの参加者ではありません');
      if ((t.obj.mult || 1) !== 1) fail('倍率がかかっている競技には使えません（倍率の重複禁止）');
      if (declsFor(room, t.kind, t.obj.id).some((d) => d.pid === pid)) fail('既に宣言済みです');
      room.rescue.declarations.push({ id: rid(), pid, target: { kind: t.kind, id: t.obj.id }, at: Date.now(), status: 'pending' });
      incUsed(room, 'double', pid);
      rescueHist(room, 'double', pid, `${me.name}が「${t.obj.name || t.obj.title}」で倍プッシュ宣言！`);
      return {};
    }
    case 'cancelDouble': {
      const t = resolveTarget(room, a.target);
      const d = declsFor(room, t.kind, t.obj.id).find((x) => x.pid === pid) || fail('宣言がありません');
      d.status = 'cancelled'; incUsed(room, 'double', pid, -1);
      rescueHist(room, 'double', pid, `${me.name}が倍プッシュ宣言を取り消し`);
      return {};
    }
    case 'activateChance': {
      requireRunning(room); requireHost(room, pid);
      const c = S.rescue.chance;
      if (!c.on) fail('逆転チャンスはOFFです');
      if (room.rescue.chanceCount >= c.count) fail('逆転チャンスは使用済みです');
      const done = computeStandings(room).events.filter((e) => e.kind !== 'swap').length;
      if (done < c.minEvents) fail(`逆転チャンスは競技${c.minEvents}件終了後から使えます（現在${done}件）`);
      const t = resolveTarget(room, a.target);
      if (t.kind === 'short' && t.obj.purpose !== 'normal') fail('対決には使えません');
      if ((t.obj.mult || 1) !== 1) fail('既に倍率がかかっています');
      refundDecls(room, t.kind, t.obj.id, '逆転チャンスと重複');
      t.obj.mult = c.mult; t.obj.chance = true;
      room.rescue.chanceCount++;
      rescueHist(room, 'chance', pid, `逆転チャンス発動！「${t.obj.name || t.obj.title}」は ${c.mult}倍！`);
      return {};
    }
    case 'gekokujo': {
      requireRunning(room);
      const G = S.rescue.gekokujo;
      if (!G.on) fail('下剋上はOFFです');
      if (room.rescue.gekokujoCount >= G.count) fail('下剋上は使用済みです');
      if (room.short) fail('短時間ゲームの終了後に実施してください');
      const sorted = standingsPositions(room);
      if (sorted.length < 4) fail('4人以上で使用できます');
      const p3 = sorted[sorted.length - 2], p4 = sorted[sorted.length - 1];
      if (p3.total === p4.total) fail('3位と4位が同点のため下剋上はできません');
      if (pid !== p4.id && !isHost) fail('暫定4位の人か代表者のみ挑戦できます');
      room.rescue.gekokujoCount++;
      rescueHist(room, 'gekokujo', p4.id, `下剋上！${p4.name}（4位）が${p3.name}（3位）に挑戦`);
      if (a.manualWinner) {
        if (![p3.id, p4.id].includes(a.manualWinner)) fail('勝者を選んでください');
        room.entries.push({ id: rid(), kind: 'duel', at: Date.now(), title: `下剋上（${a.title || '手動判定'}）`, participants: [p4.id, p3.id], purpose: 'gekokujo', winner: a.manualWinner });
        resolveDuel(room, 'gekokujo', { challenger: p4.id, defender: p3.id }, a.manualWinner, a.manualWinner === p4.id ? p3.id : p4.id);
        return {};
      }
      openShort(room, pid, a.game, a.rounds, 'gekokujo', [p4.id, p3.id], ctx);
      room.short.duel = { challenger: p4.id, defender: p3.id };
      return {};
    }
    case 'useCard': {
      if (!S.rescue.card.on) fail('救済カードはOFFです');
      if (usedCount(room, 'card', pid) >= S.rescue.card.count) fail('救済カードは使用済みです');
      const lg = room.longs.find((x) => x.id === a.lgId) || fail('ゲームが見つかりません');
      const r = lg.reports.find((x) => x.id === a.reportId) || fail('申告が見つかりません');
      if (r.kind !== 'violation' && !(r.kind === 'expose')) fail('減点にのみ使えます');
      if (r.subject !== pid) fail('自分への減点にのみ使えます');
      if (r.status !== 'approved' || r.carded) fail('承認済みの減点にのみ使えます');
      r.carded = true; incUsed(room, 'card', pid);
      rescueHist(room, 'card', pid, `${me.name}が救済カードで「${lg.name}」の減点を無効化`);
      return {};
    }

    // ----- physical -----
    case 'physOpen': {
      requireRunning(room); requireHost(room, pid);
      const title = String(a.title || '').trim().slice(0, 40) || fail('競技名を入力してください');
      room.entries.push({ id: rid(), kind: 'physical', status: 'open', at: Date.now(), title, name: title, participants: ids(room), mult: 1 });
      return { log: `物理ゲーム「${title}」の宣言受付を開始` };
    }
    case 'physRecord': {
      requireRunning(room); requireHost(room, pid);
      const P = ids(room);
      const mode = a.mode === 'direct' ? 'direct' : 'rank';
      const title = String(a.title || '').trim().slice(0, 40) || fail('競技名を入力してください');
      const data = { title, name: title, mode, note: String(a.note || '').slice(0, 100), participants: P };
      if (mode === 'rank') {
        data.ranks = {};
        for (const p of P) { const r = Number((a.ranks || {})[p]); if (!Number.isInteger(r) || r < 1 || r > P.length) fail(`${pname(room, p)}の順位を入力してください`); data.ranks[p] = r; }
      } else {
        data.raw = {};
        for (const p of P) { const v = Number((a.raw || {})[p] || 0); if (!Number.isFinite(v)) fail('得点が不正です'); data.raw[p] = v; }
      }
      let mult = Number(a.mult || 1);
      if (!Number.isFinite(mult) || mult <= 0 || mult > 100) fail('倍率が不正です');
      let e = a.id ? room.entries.find((x) => x.id === a.id && x.kind === 'physical') || fail('競技が見つかりません') : null;
      if (e && e.chance) mult = e.mult; // 逆転チャンスの倍率は固定
      data.mult = mult;
      if (e && e.status === 'open') {
        const ds = declsFor(room, 'physical', e.id);
        if (mult !== 1 && ds.length) fail('倍プッシュ宣言者がいるため倍率は通常（1倍）のみです');
        ds.forEach((d) => (d.status = 'applied'));
        Object.assign(e, data, { status: 'recorded', at: Date.now(), doubles: ds.map((d) => d.pid) });
        return { log: `物理ゲーム「${title}」結果登録` };
      }
      if (e) {
        if (mult !== 1 && (e.doubles || []).length) fail('倍プッシュ適用済みのため倍率は1倍のみです');
        Object.assign(e, data, { editedAt: Date.now() }); return { log: `物理ゲーム「${title}」を修正` };
      }
      room.entries.push({ id: rid(), kind: 'physical', status: 'recorded', at: Date.now(), doubles: [], ...data });
      return { log: `物理ゲーム「${title}」結果登録` };
    }
    case 'entryDelete': {
      requireHost(room, pid);
      const e = room.entries.find((x) => x.id === a.id) || fail('見つかりません');
      if (e.status === 'open') refundDecls(room, 'physical', e.id, '競技削除');
      if (e.chance && e.status === 'open') room.rescue.chanceCount = Math.max(0, room.rescue.chanceCount - 1);
      room.entries = room.entries.filter((x) => x.id !== a.id);
      return { log: `「${e.title}」の記録を削除（総合得点を再計算）` };
    }

    // ----- long games -----
    case 'longStart': {
      requireRunning(room); requireHost(room, pid);
      const types = Array.isArray(a.types) ? [...new Set(a.types)] : [];
      if (!types.length) fail('ゲームを選んでください');
      const open = room.longs.filter(long.isOpen);
      if (open.length + types.length > S.maxLong) fail(`長時間ゲームは同時に${S.maxLong}種類までです（進行中${open.length}）`);
      for (const t of types) if (open.some((x) => x.type === t)) fail(`${long.TYPES[t].name}は既に進行中です`);
      let minutes = a.minutes === null || a.minutes === 'none' ? null : Number(a.minutes);
      if (minutes !== null && (!Number.isFinite(minutes) || minutes <= 0 || minutes > 600)) fail('制限時間が不正です');
      for (const t of types) room.longs.push(long.createLong(room, t, { minutes, scoring: a.scoring, difficulty: a.difficulty, custom: a.custom, cfg: a.cfg }, Date.now()));
      return { log: `長時間ゲーム開始：${types.map((t) => long.TYPES[t].name).join('・')}` };
    }
    case 'longAct': {
      const lg = room.longs.find((x) => x.id === a.lgId) || fail('ゲームが見つかりません');
      const r = long.act(room, lg, pid, a, Date.now(), isHost);
      return r;
    }
    case 'longEnd': {
      requireHost(room, pid);
      const lg = room.longs.find((x) => x.id === a.lgId) || fail('ゲームが見つかりません');
      if (lg.status !== 'running') return {};
      lg.status = 'judging'; lg.endedAt = Date.now();
      return { log: `「${lg.name}」終了 → 判定フェーズ（お題公開）` };
    }
    case 'longFinalize': {
      requireHost(room, pid);
      const lg = room.longs.find((x) => x.id === a.lgId) || fail('ゲームが見つかりません');
      finalizeLong(lg);
      return { log: `「${lg.name}」集計確定` };
    }
    case 'longCancel': {
      requireHost(room, pid);
      const lg = room.longs.find((x) => x.id === a.lgId) || fail('ゲームが見つかりません');
      if (lg.status === 'final') fail('集計確定済みです');
      lg.status = 'cancelled';
      return { log: `「${lg.name}」を中止（得点なし）` };
    }

    // ----- finale -----
    case 'finish': {
      requireHost(room, pid);
      if (room.phase !== 'running') fail('大会進行中ではありません');
      const openLongs = room.longs.filter(long.isOpen);
      if ((room.short || openLongs.length) && !a.mode) fail('進行中のゲームがあります');
      if (room.short) { ctx.clearTimers(room); refundDecls(room, 'short', room.short.id, '大会終了'); room.short = null; }
      for (const lg of openLongs) { if (a.mode === 'cancel') lg.status = 'cancelled'; else finalizeLong(lg); }
      room.entries.filter((e) => e.status === 'open').forEach((e) => refundDecls(room, 'physical', e.id, '大会終了'));
      room.entries = room.entries.filter((e) => e.status !== 'open');
      room.phase = 'finale';
      setupFinale(room);
      return { log: '大会終了処理を開始' };
    }
    case 'finaleDuel': {
      requireHost(room, pid);
      if (room.phase !== 'finale' || !room.finale || room.finale.stage === 'done') fail('対決はありません');
      openShort(room, pid, a.game, a.rounds, room.finale.stage, room.finale.participants, ctx);
      return {};
    }
    case 'finaleManual': {
      requireHost(room, pid);
      const F = room.finale;
      if (room.phase !== 'finale' || !F || F.stage === 'done') fail('対決はありません');
      if (!F.participants.includes(a.loser)) fail('最弱王を選んでください');
      const winner = F.participants.find((p) => p !== a.loser);
      room.entries.push({ id: rid(), kind: 'duel', at: Date.now(), title: `${purposeLabel(F.stage)}（${a.title || '手動判定'}）`, participants: F.participants, purpose: F.stage, winner, loser: a.loser });
      resolveDuel(room, F.stage, null, winner, a.loser);
      return {};
    }
    case 'announce': {
      requireHost(room, pid);
      if (room.phase !== 'finale' || !room.finale || room.finale.stage !== 'done') fail('最弱王が決まっていません');
      room.phase = 'finished';
      const { rows } = computeStandings(room);
      const loser = room.finale.loser;
      const ordered = rows.slice().sort((a, b) => (a.id === loser) - (b.id === loser) || a.rank - b.rank);
      room.final = { at: Date.now(), loser, rows: ordered, reason: room.finale.reason };
      return { log: `最終結果発表！最弱王は ${pname(room, loser)}` };
    }
    case 'backToRunning': {
      requireHost(room, pid);
      if (room.phase !== 'finale') fail('終了処理中ではありません');
      if (room.short) fail('対決中です');
      room.phase = 'running'; room.finale = null;
      return { log: '大会終了処理を取り消し、大会を再開' };
    }
    default: fail('不明な操作');
  }
}

const purposeLabel = (p) => ({ gekokujo: '下剋上', revival: '敗者復活戦', tiebreak: '最下位決定戦', normal: '' }[p] || p);

function finalizeLong(lg) {
  if (lg.status === 'final' || lg.status === 'cancelled') return;
  lg.reports.forEach((r) => { if (r.status === 'pending') { r.status = 'rejected'; r.autoRejected = true; } });
  lg.status = 'final'; lg.finalizedAt = Date.now();
  if (!lg.endedAt) lg.endedAt = lg.finalizedAt;
}

function resolveTarget(room, t) {
  t = t || {};
  if (t.kind === 'short') {
    const g = room.short;
    if (!g || g.id !== t.id) fail('対象のゲームが見つかりません');
    if (g.phase !== 'rules') fail('競技開始前のみ宣言できます');
    if (g.purpose !== 'normal') fail('対決には使えません');
    return { kind: 'short', obj: g };
  }
  if (t.kind === 'physical') {
    const e = room.entries.find((x) => x.id === t.id && x.kind === 'physical' && x.status === 'open');
    if (!e) fail('宣言受付中の物理ゲームが見つかりません（結果登録後は使用不可）');
    return { kind: 'physical', obj: e };
  }
  fail('対象を選んでください');
}

function setupFinale(room) {
  const S = room.settings;
  const sorted = standingsPositions(room);
  const n = sorted.length;
  if (S.rescue.revival.on && n >= 4) {
    const p3 = sorted[n - 2], p4 = sorted[n - 1];
    const gap = Math.round((p3.total - p4.total) * 100) / 100;
    if (gap <= S.rescue.revival.threshold) {
      room.finale = { stage: 'revival', participants: [p3.id, p4.id], gap, reason: `3位と4位の差が${gap}pt（${S.rescue.revival.threshold}pt以内）のため敗者復活戦` };
      addLog(room, room.finale.reason);
      return;
    }
  }
  const min = Math.min(...sorted.map((r) => r.total));
  const tied = sorted.filter((r) => r.total === min);
  if (tied.length === 1) {
    room.finale = { stage: 'done', participants: [], loser: tied[0].id, reason: S.rescue.revival.on && n >= 4 ? '3位と4位の差が規定を超えたため、4位が最弱王' : '総合最下位' };
  } else {
    room.finale = { stage: 'tiebreak', participants: tied.map((r) => r.id), reason: `最下位が同点（${min}pt）のため最下位決定戦` };
  }
  addLog(room, room.finale.reason);
}

function resolveDuel(room, purpose, duel, winner, loser) {
  if (purpose === 'gekokujo') {
    const { challenger, defender } = duel || {};
    if (winner === challenger) {
      room.entries.push({ id: rid(), kind: 'swap', at: Date.now() + 1, title: '下剋上成功：総合得点を交換', a: challenger, b: defender });
      rescueHist(room, 'gekokujo', challenger, `下剋上成功！${pname(room, challenger)}と${pname(room, defender)}の総合得点を交換`);
    } else rescueHist(room, 'gekokujo', challenger, `下剋上失敗。順位・得点はそのまま`);
    return;
  }
  if (purpose === 'revival' || purpose === 'tiebreak') {
    const F = room.finale;
    if (purpose === 'tiebreak' && F.participants.length > 2) {
      // multi-way tie: eliminate the winner(s) until one loser remains
    }
    F.stage = 'done'; F.loser = loser; F.winner = winner;
    F.reason = `${purposeLabel(purpose)}で${pname(room, winner)}が勝利、${pname(room, loser)}が最弱王に`;
    if (purpose === 'revival') rescueHist(room, 'revival', winner, `敗者復活戦：${pname(room, winner)}が罰ゲーム回避！`);
    addLog(room, F.reason);
  }
}

// ---------- per-player view ----------
function view(room, pid, ctx) {
  const st = computeStandings(room);
  const g = room.short;
  let shortView = null;
  if (g) {
    shortView = {
      id: g.id, type: g.type, name: g.name, rounds: g.rounds, participants: g.participants, phase: g.phase, purpose: g.purpose, mult: g.mult, chance: !!g.chance, openedBy: g.openedBy,
      rules: short.games[g.type].rules, roundsCfg: short.games[g.type].rounds,
      doubles: declsFor(room, 'short', g.id).map((d) => d.pid),
      state: g.phase === 'playing' || g.phase === 'result' ? short.games[g.type].view(g, pid) : null,
      ranking: g.ranking,
    };
  }
  const R = room.rescue;
  const S = room.settings;
  const me = room.players.find((p) => p.id === pid);
  return {
    serverNow: Date.now(),
    room: { code: room.code, phase: room.phase, settings: S, hostId: room.hostId, startedAt: room.startedAt },
    me: { id: pid, name: me.name, pin: me.pin, isHost: room.hostId === pid },
    players: room.players.map((p) => ({ id: p.id, name: p.name, online: ctx.isOnline(room, p.id) })),
    standings: st.rows,
    events: st.events.reverse(),
    entriesOpen: room.entries.filter((e) => e.status === 'open').map((e) => ({ id: e.id, title: e.title, mult: e.mult, chance: !!e.chance, doubles: declsFor(room, 'physical', e.id).map((d) => d.pid) })),
    short: shortView,
    longs: room.longs.map((lg) => long.view(room, lg, pid)),
    rescue: {
      doubleLeft: S.rescue.double.on ? S.rescue.double.count - usedCount(room, 'double', pid) : 0,
      cardLeft: S.rescue.card.on ? S.rescue.card.count - usedCount(room, 'card', pid) : 0,
      used: R.used, gekokujoLeft: S.rescue.gekokujo.on ? S.rescue.gekokujo.count - R.gekokujoCount : 0,
      chanceLeft: S.rescue.chance.on ? S.rescue.chance.count - R.chanceCount : 0,
      history: R.history.slice().reverse(),
    },
    finale: room.finale, final: room.final,
    log: room.log.slice(-40).reverse(),
    catalog: { short: short.catalog, long: long.catalog },
  };
}

// called every second by the server: auto-end long games whose timer expired
function tick(room) {
  let changed = false;
  for (const lg of room.longs) {
    if (lg.status === 'running' && lg.endsAt && Date.now() >= lg.endsAt) {
      lg.status = 'judging'; lg.endedAt = lg.endsAt; changed = true;
      addLog(room, `「${lg.name}」制限時間終了 → 判定フェーズ（お題公開）`);
    }
  }
  return changed;
}

function restoreTimers(room, ctx) {
  const g = room.short;
  if (g && g.phase === 'playing') {
    const gm = short.games[g.type];
    if (gm.restore) gm.restore(g, makeApi(room, ctx));
  }
}

module.exports = { newRoom, handle, view, tick, addLog, restoreTimers, computeStandings, entryPoints };
