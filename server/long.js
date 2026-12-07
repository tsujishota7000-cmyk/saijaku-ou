'use strict';
const { rid, shuffle, fail, rankScores } = require('./util');
const topics = require('./topics');

// visibility: 'others' = everyone except self, 'self' = only self, 'all' = everyone
const TYPES = {
  ngword: { name: 'NGワード', vis: 'others', pool: 'ngword', kinds: ['violation'], cfg: { penalty: -1 },
    rules: '各自にNGワードが設定される。自分のNGワードは見えず、他の3人のものだけ見える。自然な会話で相手に言わせたら「違反申告」。' },
  mission: { name: '秘密ミッション', vis: 'self', pool: 'mission', kinds: ['achieve'], cfg: { success: 2, per: 3 },
    rules: '本人だけが見られる秘密ミッションが複数配られる。バレずに達成したら「達成申告」し、他の人が承認する。' },
  ngaction: { name: 'NGアクション', vis: 'others', pool: 'ngaction', kinds: ['violation'], cfg: { penalty: -1 },
    rules: '各自に禁止行動が設定される。本人には見えず、他の人だけが見える。本人がやってしまったら「違反申告」。' },
  target: { name: 'ターゲット', vis: 'self', pool: 'targetword', kinds: ['achieve'], cfg: { success: 3 },
    rules: '標的となる相手と、その相手に言わせる言葉が秘密で指定される。自分が誰に狙われているかは分からない。言わせたら「達成申告」。' },
  hidden: { name: '潜伏ワード', vis: 'self', pool: 'hidden', kinds: ['expose', 'achieve'], cfg: { success: 3, exposeBonus: 2, exposed: -1 },
    rules: '本人だけに指定された言葉を、怪しまれずに会話へ混ぜる。怪しいと思ったら「見破り」で言葉を当てる（本人が正誤判定）。見破られたら失敗。終了後の判定で「使えた」を申告し承認されれば成功。' },
  lie: { name: '嘘つき潜伏', vis: 'self', pool: 'lie', kinds: ['achieve'], cfg: { success: 3 },
    rules: '本人だけに指定された架空のエピソードを、本当の話として会話の中で信じ込ませる。終了時に内容を公開し、信じてもらえたかを他の人が判定する。' },
  forbidden: { name: '禁止回答', vis: 'all', pool: 'forbidden', kinds: ['violation'], cfg: { penalty: -1 },
    rules: '各自に禁止回答が設定され全員に公開される。本人は言わないように会話し、他の人は自然な質問で引き出す。言ったら「違反申告」。' },
  prophecy: { name: '行動予言', vis: 'self', pool: null, kinds: ['achieve'], cfg: { success: 2, per: 2 },
    rules: '制限時間内に「誰が・どんな発言/行動をするか」を予想して確定する（確定後は変更不可）。終了後の判定で的中を申告し、他の人が承認すれば得点。' },
};

function poolFor(type, difficulty, custom) {
  if (custom && custom.length) return custom.map((t) => ({ t, d: 2 }));
  const all = topics[TYPES[type].pool] || [];
  const f = difficulty && difficulty !== 'all' ? all.filter((x) => x.d === Number(difficulty)) : all;
  return f.length ? f : all;
}

// pick distinct topics for each player, avoiding ones already given to that player in this room
function pickFor(room, type, pool, pid, taken, n = 1) {
  const usedKey = type;
  room.usedPlayerTopics[pid] = room.usedPlayerTopics[pid] || {};
  const used = new Set(room.usedPlayerTopics[pid][usedKey] || []);
  let cand = shuffle(pool.map((x) => x.t).filter((t) => !taken.has(t) && !used.has(t)));
  if (cand.length < n) cand = cand.concat(shuffle(pool.map((x) => x.t).filter((t) => !taken.has(t) && !cand.includes(t))));
  const out = cand.slice(0, n);
  out.forEach((t) => taken.add(t));
  room.usedPlayerTopics[pid][usedKey] = [...used, ...out];
  return out;
}

function createLong(room, type, opt, now) {
  const T = TYPES[type];
  if (!T) fail('不明な長時間ゲーム');
  const ids = room.players.map((p) => p.id);
  const cfg = { ...T.cfg, ...(opt.cfg && opt.cfg[type] ? sanitizeCfg(opt.cfg[type]) : {}) };
  const lg = {
    id: rid(), type, name: T.name, startedAt: now, endsAt: opt.minutes ? now + opt.minutes * 60000 : null,
    status: 'running', scoring: opt.scoring === 'direct' ? 'direct' : 'rank', difficulty: opt.difficulty || 'all',
    cfg, assign: {}, reports: [], predictions: {}, exposed: {}, finalizedAt: null,
  };
  const pool = T.pool ? poolFor(type, opt.difficulty, opt.custom && opt.custom[type]) : [];
  const taken = new Set();
  if (type === 'target') {
    // derangement: nobody targets themselves
    let order;
    do { order = shuffle(ids); } while (order.some((p, i) => p === ids[i]));
    ids.forEach((p, i) => (lg.assign[p] = { target: order[i], word: pickFor(room, type, pool, p, taken)[0] }));
  } else if (type === 'mission') {
    ids.forEach((p) => (lg.assign[p] = { items: pickFor(room, type, pool, p, taken, Math.max(1, Math.min(5, cfg.per || 3))) }));
  } else if (type === 'prophecy') {
    ids.forEach((p) => (lg.predictions[p] = { items: [], locked: false }));
  } else {
    ids.forEach((p) => (lg.assign[p] = { word: pickFor(room, type, pool, p, taken)[0] }));
  }
  return lg;
}

function sanitizeCfg(c) {
  const o = {};
  for (const k of ['penalty', 'success', 'exposeBonus', 'exposed', 'per']) if (c[k] !== undefined && c[k] !== '' && Number.isFinite(Number(c[k]))) o[k] = Math.round(Number(c[k]));
  return o;
}

const isOpen = (lg) => lg.status === 'running' || lg.status === 'judging';
const revealed = (lg) => lg.status === 'judging' || lg.status === 'final' || lg.status === 'cancelled';

function voters(room, lg, r) {
  if (r.kind === 'expose') return [r.subject];
  return room.players.map((p) => p.id).filter((p) => p !== r.reporter);
}

function resolveIfDecided(room, lg, r, now) {
  const v = voters(room, lg, r);
  const yes = v.filter((p) => r.votes[p] === true).length;
  const no = v.filter((p) => r.votes[p] === false).length;
  const need = Math.floor(v.length / 2) + 1;
  if (yes >= need) { r.status = 'approved'; r.resolvedAt = now; }
  else if (no >= need) { r.status = 'rejected'; r.resolvedAt = now; }
  else if (yes + no === v.length) r.split = true; // host decides
  if (r.status === 'approved' && r.kind === 'expose') lg.exposed[r.subject] = true;
}

// points produced by an approved report: {pid: pts}
function reportPoints(lg, r) {
  if (r.status !== 'approved' || r.carded) return {};
  const c = lg.cfg;
  if (r.kind === 'violation') return { [r.subject]: c.penalty ?? -1 };
  if (r.kind === 'achieve') return { [r.subject]: c.success ?? 1 };
  if (r.kind === 'expose') return { [r.reporter]: c.exposeBonus ?? 0, [r.subject]: c.exposed ?? 0 };
  return {};
}

function inGameScores(room, lg) {
  const sc = {};
  room.players.forEach((p) => (sc[p.id] = 0));
  lg.reports.forEach((r) => { const pts = reportPoints(lg, r); for (const k in pts) sc[k] = (sc[k] || 0) + pts[k]; });
  return sc;
}

// entries contributed to the overall standings
function derivedEntries(room, lg) {
  if (lg.status === 'cancelled') return [];
  const ids = room.players.map((p) => p.id);
  if (lg.scoring === 'direct') {
    return lg.reports.filter((r) => r.status === 'approved' && !r.carded).map((r) => ({
      id: `${lg.id}:${r.id}`, kind: 'long', at: r.resolvedAt, title: `${lg.name}（${kindLabel(r.kind)}）`, base: reportPoints(lg, r), participants: ids, mult: 1, doubles: [],
    }));
  }
  if (lg.status !== 'final') return [];
  const sc = inGameScores(room, lg);
  const ranks = rankScores(sc, ids, true);
  return [{ id: lg.id, kind: 'long', at: lg.finalizedAt, title: lg.name, ranks, scores: sc, participants: ids, mult: 1, doubles: [] }];
}
const kindLabel = (k) => ({ violation: '違反', achieve: '達成', expose: '見破り' }[k]);

function act(room, lg, pid, a, now, isHost) {
  const T = TYPES[lg.type];
  const ids = room.players.map((p) => p.id);
  const findR = () => lg.reports.find((x) => x.id === a.reportId) || fail('申告が見つかりません');
  switch (a.op) {
    case 'report': {
      if (!isOpen(lg)) fail('このゲームは終了しています');
      const kind = a.kind;
      if (!T.kinds.includes(kind)) fail('この申告はできません');
      const subject = kind === 'achieve' ? pid : a.subject;
      if (!ids.includes(subject)) fail('対象者を選んでください');
      const detail = {};
      if (kind === 'violation') {
        if (lg.status !== 'running') fail('違反申告は進行中のみ可能です');
        if (lg.reports.some((r) => r.kind === 'violation' && r.subject === subject && r.status === 'pending')) fail('この人への違反申告が判定待ちです');
      } else if (kind === 'expose') {
        if (lg.status !== 'running') fail('見破りは進行中のみ可能です');
        if (subject === pid) fail('自分は見破れません');
        if (lg.exposed[subject]) fail('既に見破られています');
        if (lg.reports.some((r) => r.kind === 'expose' && r.subject === subject && r.reporter === pid && r.status === 'pending')) fail('判定待ちの見破りがあります');
        detail.guess = String(a.guess || '').trim().slice(0, 30) || fail('言葉を入力してください');
      } else if (kind === 'achieve') {
        if ((lg.type === 'lie' || lg.type === 'hidden' || lg.type === 'prophecy') && lg.status !== 'judging') fail('終了後の判定フェーズで申告してください');
        if (lg.type === 'hidden' && lg.exposed[pid]) fail('見破られているため成功できません');
        let index = 0;
        if (lg.type === 'mission') {
          index = Number(a.index);
          if (!lg.assign[pid].items[index]) fail('ミッションを選んでください');
          detail.text = lg.assign[pid].items[index];
        } else if (lg.type === 'prophecy') {
          index = Number(a.index);
          const it = lg.predictions[pid].items[index];
          if (!it || !lg.predictions[pid].locked) fail('確定済みの予言を選んでください');
          detail.text = it.text; detail.about = it.about;
        } else if (lg.type === 'target') { detail.text = `${lg.assign[pid].word}`; detail.about = lg.assign[pid].target; }
        else detail.text = lg.assign[pid].word;
        detail.index = index;
        if (lg.reports.some((r) => r.kind === 'achieve' && r.subject === pid && r.detail.index === index && (r.status === 'pending' || r.status === 'approved'))) fail('既に申告済みです');
      }
      const r = { id: rid(), kind, reporter: pid, subject, detail, votes: {}, status: 'pending', at: now, note: String(a.note || '').slice(0, 60) };
      lg.reports.push(r);
      return { log: `${T.name}：${kindLabel(kind)}申告` };
    }
    case 'vote': {
      const r = findR();
      if (r.status !== 'pending') fail('判定済みです');
      if (!voters(room, lg, r).includes(pid)) fail('この申告には投票できません');
      r.votes[pid] = !!a.yes;
      resolveIfDecided(room, lg, r, now);
      return {};
    }
    case 'decide': {
      if (!isHost) fail('代表者のみ確定できます');
      const r = findR();
      if (r.status !== 'pending') fail('判定済みです');
      r.status = a.yes ? 'approved' : 'rejected'; r.resolvedAt = now; r.byHost = true;
      if (r.status === 'approved' && r.kind === 'expose') lg.exposed[r.subject] = true;
      return { log: `${T.name}：代表者が${a.yes ? '承認' : '否認'}で確定` };
    }
    case 'cancelReport': {
      const r = findR();
      if (r.status === 'pending' && r.reporter === pid) { r.status = 'cancelled'; return {}; }
      if (isHost && (r.status === 'approved' || r.status === 'pending')) {
        r.status = 'revoked'; r.resolvedAt = now;
        if (r.kind === 'expose') lg.exposed[r.subject] = lg.reports.some((x) => x.kind === 'expose' && x.subject === r.subject && x.status === 'approved');
        return { log: `${T.name}：申告を取り消し` };
      }
      fail('取り消しできません');
    }
    case 'setPredictions': {
      if (lg.type !== 'prophecy' || lg.status !== 'running') fail('予言できません');
      const P = lg.predictions[pid];
      if (P.locked) fail('確定済みのため変更できません');
      const per = lg.cfg.per || 2;
      const items = (Array.isArray(a.items) ? a.items : []).slice(0, per).map((x) => ({ about: ids.includes(x.about) ? x.about : null, text: String(x.text || '').trim().slice(0, 60) })).filter((x) => x.text && x.about);
      if (!items.length) fail('予言を入力してください');
      P.items = items; P.locked = true; P.lockedAt = now;
      return { log: '行動予言：予言を確定' };
    }
    default: fail('不明な操作');
  }
}

function view(room, lg, pid) {
  const T = TYPES[lg.type];
  const rev = revealed(lg);
  const assign = {};
  for (const p of room.players) {
    const a = lg.assign[p.id];
    const visible = rev || T.vis === 'all' || (T.vis === 'others' ? p.id !== pid : p.id === pid);
    assign[p.id] = visible ? a || null : 'hidden';
  }
  const preds = {};
  for (const p of room.players) {
    const P = lg.predictions[p.id];
    if (!P) continue;
    preds[p.id] = rev || p.id === pid ? P : { locked: P.locked, count: P.items.length, hidden: true };
  }
  const reports = lg.reports.filter((r) => r.status !== 'cancelled').map((r) => {
    // a claim reveals its own mission/word so the others can judge it
    return { ...r, voters: voters(room, lg, r), myVote: r.votes[pid] ?? null, votes: undefined, yes: Object.values(r.votes).filter(Boolean).length, no: Object.values(r.votes).filter((x) => x === false).length };
  });
  return {
    id: lg.id, type: lg.type, name: lg.name, rules: T.rules, vis: T.vis, kinds: T.kinds, status: lg.status, scoring: lg.scoring, cfg: lg.cfg,
    startedAt: lg.startedAt, endsAt: lg.endsAt, finalizedAt: lg.finalizedAt, difficulty: lg.difficulty,
    assign, predictions: preds, exposed: lg.exposed, reports, scores: inGameScores(room, lg),
  };
}

const catalog = Object.entries(TYPES).map(([id, t]) => ({ id, name: t.name, rules: t.rules, cfg: t.cfg, kinds: t.kinds }));
module.exports = { TYPES, catalog, createLong, act, view, derivedEntries, isOpen, inGameScores };
