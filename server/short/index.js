'use strict';
const { simul, intIn, uniqueMax } = require('./simul');
const { fail, randInt, shuffle, norm } = require('../util');
const topics = require('../topics');

// ---------- simultaneous-submit games ----------
const giri = simul({
  id: 'giri', name: 'ギリギリ数字対決', minP: 2, maxP: 8, rounds: { def: 3, min: 1, max: 10 },
  rules: '各自1〜100の数字を秘密で選択。他の人と被っていない最大の数字を選んだ人がラウンド勝利（+1）。勝利数が多い人が上位。',
  inputFor: () => ({ kind: 'number', min: 1, max: 100 }),
  validate: (s, g, p, v) => intIn(v, 1, 100),
  score(s, g, subs) {
    const w = uniqueMax(subs, g.participants);
    return { points: w ? { [w]: 1 } : {}, summary: w ? { winner: w } : { text: '被りなしの勝者なし' } };
  },
});

const BETRAY = { 0: [2, null], 1: [5, -2], 2: [1, -1], 3: [-2, 5], 4: [-3, null] };
const betrayal = simul({
  id: 'betrayal', name: '裏切り者ゲーム', minP: 4, maxP: 4, rounds: { def: 3, min: 1, max: 10 },
  rules: '「協力」か「裏切り」を秘密で選択し同時公開。\n全員協力：全員+2 / 1人裏切り：裏切り+5・他−2 / 2人裏切り：裏切り+1・他−1 / 3人裏切り：協力した1人+5・他−2 / 全員裏切り：全員−3。合計得点で順位決定。',
  inputFor: () => ({ kind: 'choice', options: ['協力', '裏切り'] }),
  validate: (s, g, p, v) => (['協力', '裏切り'].includes(v) ? v : fail('選択してください')),
  score(s, g, subs) {
    const k = g.participants.filter((p) => subs[p] === '裏切り').length;
    const [bt, co] = BETRAY[k];
    const points = {};
    g.participants.forEach((p) => {
      if (k === 0) points[p] = 2;
      else if (k === 4) points[p] = -3;
      else points[p] = subs[p] === '裏切り' ? bt : co;
    });
    return { points, summary: { text: `裏切り ${k}人` } };
  },
});

const auction = simul({
  id: 'auction', name: '数字オークション', minP: 2, maxP: 8, rounds: { def: 5, min: 1, max: 10 },
  rules: '各自1,000ポイントを保有。入札額を秘密で入力し、最高額の人がラウンド勝利。勝者だけが入札額を消費（同額トップは勝者なし・消費なし）。勝利数で順位、同数なら残りポイントが多い方が上位。',
  init(s, g) { s.money = {}; g.participants.forEach((p) => (s.money[p] = 1000)); },
  inputFor: (s, g, p) => ({ kind: 'number', min: 0, max: s.money[p], label: `残り ${s.money[p]}pt` }),
  validate: (s, g, p, v) => intIn(v, 0, s.money[p]),
  score(s, g, subs) {
    const max = Math.max(...g.participants.map((p) => subs[p]));
    const top = g.participants.filter((p) => subs[p] === max);
    if (top.length === 1 && max > 0) {
      s.money[top[0]] -= max;
      return { points: { [top[0]]: 1 }, summary: { winner: top[0] } };
    }
    return { points: {}, summary: { text: '同額トップのため勝者なし' } };
  },
  finalScores: (s) => ({ scores: { ...s.totals }, higherBetter: true, tiebreak: { ...s.money }, display: Object.fromEntries(Object.keys(s.totals).map((p) => [p, `${s.totals[p]}勝（残り${s.money[p]}pt）`])) }),
  extraView: (s, g, p) => ({ myMoney: s.money[p], money: s.phase === 'reveal' || s.finished ? s.money : null }),
});

const lastcard = simul({
  id: 'lastcard', name: '最後の1枚', minP: 2, maxP: 8, rounds: { def: 5, min: 3, max: 9 },
  rules: '全員が同じ数字カード（1〜ラウンド数）を持つ。毎ラウンド1枚選んで同時公開し、他と被っていない最大の数字が勝利（+1）。使ったカードは再使用不可。',
  init(s, g) { s.hands = {}; g.participants.forEach((p) => (s.hands[p] = Array.from({ length: g.rounds }, (_, i) => i + 1))); },
  inputFor: (s, g, p) => ({ kind: 'card', options: s.hands[p] }),
  validate(s, g, p, v) {
    const n = Number(v);
    if (!s.hands[p].includes(n)) fail('そのカードは使えません');
    s.hands[p] = s.hands[p].filter((x) => x !== n);
    return n;
  },
  score(s, g, subs) {
    const w = uniqueMax(subs, g.participants);
    return { points: w ? { [w]: 1 } : {}, summary: w ? { winner: w } : { text: '勝者なし' } };
  },
});

const minority = simul({
  id: 'minority', name: '少数派ゲーム', minP: 3, maxP: 8, rounds: { def: 3, min: 1, max: 10 },
  rules: '二択のお題に全員が回答。少数派を選んだ人が+1。同数（2対2）や全員一致は引き分け。',
  onRound(s, g, api) { s.info = { topic: api.topic('minority') }; },
  inputFor: (s) => ({ kind: 'choice', options: s.info.topic }),
  validate: (s, g, p, v) => (s.info.topic.includes(v) ? v : fail('選択してください')),
  score(s, g, subs) {
    const [a, b] = s.info.topic;
    const ca = g.participants.filter((p) => subs[p] === a).length;
    const cb = g.participants.length - ca;
    if (ca === cb || ca === 0 || cb === 0) return { points: {}, summary: { text: '引き分け' } };
    const min = ca < cb ? a : b;
    const points = {};
    g.participants.forEach((p) => { if (subs[p] === min) points[p] = 1; });
    return { points, summary: { text: `少数派：${min}` } };
  },
});

const synchro = simul({
  id: 'synchro', name: 'シンクロゲーム', minP: 2, maxP: 8, rounds: { def: 3, min: 1, max: 10 },
  rules: 'お題に自由回答。他の人と回答が一致した人数がそのまま得点（ひらがな/カタカナ・空白の違いは同一扱い）。',
  onRound(s, g, api) { s.info = { prompt: api.topic('synchro') }; },
  inputFor: () => ({ kind: 'text' }),
  validate(s, g, p, v) {
    const t = String(v || '').trim().slice(0, 30);
    if (!t) fail('回答を入力してください');
    return t;
  },
  score(s, g, subs) {
    const points = {};
    g.participants.forEach((p) => {
      points[p] = g.participants.filter((q) => q !== p && norm(subs[q]) === norm(subs[p])).length;
    });
    return { points, summary: { text: '一致した人数が得点' } };
  },
});

// ---------- custom games ----------
const dice = {
  id: 'dice', name: '限界突破ダイス', minP: 2, maxP: 8, rounds: { def: 3, min: 1, max: 10 },
  rules: '自分のスマホでサイコロを振る。2〜6はそのラウンドの得点に加算、1が出るとそのラウンドの得点は消滅。好きなタイミングで「確定」すると加算。全ラウンド合計で順位決定。',
  create(g) {
    const s = { round: 1, phase: 'play', totals: {}, cur: {}, history: [] };
    g.participants.forEach((p) => (s.totals[p] = 0));
    resetDice(s, g);
    return s;
  },
  act(g, pid, a) {
    const s = g.state;
    if (a.op === 'next') {
      if (s.phase !== 'reveal' || a.round !== s.round) return;
      if (s.round >= g.rounds) { s.finished = true; s.final = { scores: { ...s.totals }, higherBetter: true }; return; }
      s.round++; s.phase = 'play'; resetDice(s, g); return;
    }
    if (s.phase !== 'play') fail('今は振れません');
    const c = s.cur[pid];
    if (c.done) fail('このラウンドは終了しています');
    if (a.op === 'roll') {
      const d = randInt(1, 6);
      c.rolls.push(d);
      if (d === 1) { c.pot = 0; c.done = true; c.bust = true; } else c.pot += d;
    } else if (a.op === 'stop') {
      if (!c.rolls.length) fail('最低1回は振ってください');
      c.done = true; s.totals[pid] += c.pot;
    } else fail('不明な操作');
    if (g.participants.every((p) => s.cur[p].done)) {
      s.history.push({ round: s.round, res: JSON.parse(JSON.stringify(s.cur)) });
      s.phase = 'reveal';
    }
  },
  view: (g) => ({ round: g.state.round, phase: g.state.phase, totals: g.state.totals, cur: g.state.cur, history: g.state.history }),
};
function resetDice(s, g) { g.participants.forEach((p) => (s.cur[p] = { rolls: [], pot: 0, done: false, bust: false })); }

const russian = {
  id: 'russian', name: 'ロシアンカード', minP: 2, maxP: 8, rounds: { def: 3, min: 1, max: 10 },
  rules: '人数分のカードのうち1枚がハズレ。誰も自分のカードは見えない。順番に「誰かと交換」か「そのまま」を選び、最後に一斉公開。ハズレを持っていなかった人が+1。合計で順位決定。',
  create(g) {
    const s = { round: 1, phase: 'play', totals: {}, history: [] };
    g.participants.forEach((p) => (s.totals[p] = 0));
    dealRussian(s, g);
    return s;
  },
  act(g, pid, a) {
    const s = g.state;
    if (a.op === 'next') {
      if (s.phase !== 'reveal' || a.round !== s.round) return;
      if (s.round >= g.rounds) { s.finished = true; s.final = { scores: { ...s.totals }, higherBetter: true }; return; }
      s.round++; s.phase = 'play'; dealRussian(s, g); return;
    }
    if (s.phase !== 'play') fail('今は操作できません');
    if (s.order[s.turn] !== pid) fail('あなたの番ではありません');
    if (a.op === 'keep') s.actions.push({ p: pid, swap: null });
    else if (a.op === 'swap') {
      if (!g.participants.includes(a.target) || a.target === pid) fail('交換相手を選んでください');
      [s.cards[pid], s.cards[a.target]] = [s.cards[a.target], s.cards[pid]];
      s.actions.push({ p: pid, swap: a.target });
    } else fail('不明な操作');
    s.turn++;
    if (s.turn >= s.order.length) {
      const loser = g.participants.find((p) => s.cards[p] === 'X');
      g.participants.forEach((p) => { if (p !== loser) s.totals[p] += 1; });
      s.history.push({ round: s.round, loser, actions: s.actions });
      s.phase = 'reveal';
    }
  },
  view(g) {
    const s = g.state;
    return { round: s.round, phase: s.phase, totals: s.totals, order: s.order, turn: s.turn, actions: s.actions, history: s.history };
  },
};
function dealRussian(s, g) {
  const n = g.participants.length;
  const loser = g.participants[randInt(0, n - 1)];
  s.cards = {};
  g.participants.forEach((p) => (s.cards[p] = p === loser ? 'X' : 'O'));
  const k = (s.round - 1) % n;
  s.order = g.participants.slice(k).concat(g.participants.slice(0, k));
  s.turn = 0; s.actions = [];
}

const chicken = {
  id: 'chicken', name: 'チキンレース21', minP: 2, maxP: 6, rounds: { def: 3, min: 1, max: 10 },
  rules: '山札（A=1、2〜10、J/Q/K=10）からカードを引き、合計を21に近づける。21を超えたらそのラウンド0点。引くか止めるかは各自の判断。他人の合計はラウンド終了まで非公開。ラウンドごとの合計（21以下）を加算して順位決定。',
  create(g) {
    const s = { round: 1, phase: 'play', totals: {}, history: [] };
    g.participants.forEach((p) => (s.totals[p] = 0));
    dealChicken(s, g);
    return s;
  },
  act(g, pid, a) {
    const s = g.state;
    if (a.op === 'next') {
      if (s.phase !== 'reveal' || a.round !== s.round) return;
      if (s.round >= g.rounds) { s.finished = true; s.final = { scores: { ...s.totals }, higherBetter: true }; return; }
      s.round++; s.phase = 'play'; dealChicken(s, g); return;
    }
    if (s.phase !== 'play') fail('今は操作できません');
    const h = s.hands[pid];
    if (h.done) fail('このラウンドは終了しています');
    if (a.op === 'draw') {
      h.cards.push(s.deck.pop());
      const sum = h.cards.reduce((x, y) => x + y, 0);
      if (sum > 21) { h.done = true; h.bust = true; }
    } else if (a.op === 'stop') h.done = true;
    else fail('不明な操作');
    if (g.participants.every((p) => s.hands[p].done)) {
      const res = {};
      g.participants.forEach((p) => {
        const sum = s.hands[p].cards.reduce((x, y) => x + y, 0);
        const pts = s.hands[p].bust ? 0 : sum;
        s.totals[p] += pts;
        res[p] = { cards: s.hands[p].cards, sum, bust: s.hands[p].bust, pts };
      });
      s.history.push({ round: s.round, res });
      s.phase = 'reveal';
    }
  },
  view(g, pid) {
    const s = g.state;
    const others = {};
    g.participants.forEach((p) => (others[p] = { count: s.hands[p].cards.length, done: s.hands[p].done }));
    return { round: s.round, phase: s.phase, totals: s.totals, mine: s.hands[pid] || null, others, history: s.history };
  },
};
function dealChicken(s, g) {
  const deck = [];
  for (let suit = 0; suit < 4; suit++) for (let r = 1; r <= 13; r++) deck.push(Math.min(r, 10));
  s.deck = shuffle(deck);
  s.hands = {};
  g.participants.forEach((p) => (s.hands[p] = { cards: [s.deck.pop()], done: false, bust: false }));
}

const clock = {
  id: 'clock', name: '体内時計対決', minP: 2, maxP: 8, rounds: { def: 3, min: 1, max: 10 },
  rules: '指定された秒数を体内時計で計る。「スタート」を押し、指定秒数が経ったと思ったら「ストップ」。計測中は経過時間は表示されない。ズレ（秒）の合計が小さい人が上位。',
  create(g) {
    const s = { round: 1, phase: 'play', totals: {}, subs: {}, history: [] };
    g.participants.forEach((p) => (s.totals[p] = 0));
    s.target = randInt(5, 15);
    return s;
  },
  act(g, pid, a) {
    const s = g.state;
    if (a.op === 'next') {
      if (s.phase !== 'reveal' || a.round !== s.round) return;
      if (s.round >= g.rounds) { s.finished = true; s.final = { scores: roundObj(s.totals), higherBetter: false, display: Object.fromEntries(Object.entries(s.totals).map(([p, v]) => [p, `ズレ合計 ${v.toFixed(2)}秒`])) }; return; }
      s.round++; s.phase = 'play'; s.subs = {}; s.target = randInt(5, 15); return;
    }
    if (a.op !== 'submit') fail('不明な操作');
    if (s.phase !== 'play' || a.round !== s.round) fail('今は送信できません');
    if (s.subs[pid] !== undefined) fail('送信済みです');
    const ms = Number(a.ms);
    if (!Number.isFinite(ms) || ms < 0 || ms > 120000) fail('計測値が不正です');
    s.subs[pid] = ms;
    if (g.participants.every((p) => s.subs[p] !== undefined)) {
      const res = {};
      g.participants.forEach((p) => {
        const diff = Math.abs(s.subs[p] / 1000 - s.target);
        s.totals[p] = Math.round((s.totals[p] + diff) * 100) / 100;
        res[p] = { sec: Math.round(s.subs[p]) / 1000, diff: Math.round(diff * 100) / 100 };
      });
      s.history.push({ round: s.round, target: s.target, res });
      s.phase = 'reveal';
    }
  },
  view: (g, pid) => { const s = g.state; return { round: s.round, phase: s.phase, target: s.target, submitted: Object.keys(s.subs), mine: s.subs[pid] ?? null, totals: s.totals, history: s.history }; },
};
const roundObj = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, Math.round(v * 100)]));

const memory = {
  id: 'memory', name: '記憶力対決', minP: 1, maxP: 8, rounds: { def: 4, min: 1, max: 10 },
  rules: '数字が数秒だけ表示される。消えたら記憶した数字を正確に入力。ラウンドごとに桁数が増える。正解数が多い人が上位。',
  create(g, api) {
    const s = { round: 1, phase: 'show', totals: {}, subs: {}, history: [] };
    g.participants.forEach((p) => (s.totals[p] = 0));
    startMemory(s, g, api);
    return s;
  },
  act(g, pid, a, api) {
    const s = g.state;
    if (a.op === 'next') {
      if (s.phase !== 'reveal' || a.round !== s.round) return;
      if (s.round >= g.rounds) { s.finished = true; s.final = { scores: { ...s.totals }, higherBetter: true }; return; }
      s.round++; s.subs = {}; startMemory(s, g, api); return;
    }
    if (a.op !== 'submit') fail('不明な操作');
    if (s.phase !== 'input' || a.round !== s.round) fail('今は入力できません');
    if (s.subs[pid] !== undefined) fail('送信済みです');
    s.subs[pid] = String(a.value || '').replace(/\D/g, '').slice(0, 20);
    if (g.participants.every((p) => s.subs[p] !== undefined)) {
      const res = {};
      g.participants.forEach((p) => { const ok = s.subs[p] === s.digits; if (ok) s.totals[p]++; res[p] = { ans: s.subs[p], ok }; });
      s.history.push({ round: s.round, digits: s.digits, res });
      s.phase = 'reveal';
    }
  },
  view(g, pid) {
    const s = g.state;
    return { round: s.round, phase: s.phase, digits: s.phase === 'show' ? s.digits : null, len: s.digits.length, showUntil: s.showUntil, submitted: Object.keys(s.subs), mine: s.subs[pid] ?? null, totals: s.totals, history: s.history };
  },
  restore(g) { if (g.state.phase === 'show') g.state.phase = 'input'; },
};
function startMemory(s, g, api) {
  const len = 3 + s.round;
  s.digits = Array.from({ length: len }, () => randInt(0, 9)).join('');
  s.phase = 'show';
  const ms = 1500 + len * 500;
  s.showUntil = api.now() + ms;
  const r = s.round;
  api.schedule(ms, () => { if (s.round === r && s.phase === 'show') s.phase = 'input'; });
}

const reaction = {
  id: 'reaction', name: '反射神経対決', minP: 2, maxP: 8, rounds: { def: 3, min: 1, max: 10 },
  rules: '画面が「待て」の間は押さない。ランダムなタイミングで「押せ！」が出たら即タップ。最速の人がラウンド勝利（+1）。合図の前に押すとフライングで失格。',
  create(g, api) {
    const s = { round: 1, phase: 'wait', totals: {}, res: {}, history: [] };
    g.participants.forEach((p) => (s.totals[p] = 0));
    armReaction(s, g, api);
    return s;
  },
  act(g, pid, a, api) {
    const s = g.state;
    if (a.op === 'next') {
      if (s.phase !== 'reveal' || a.round !== s.round) return;
      if (s.round >= g.rounds) { s.finished = true; s.final = { scores: { ...s.totals }, higherBetter: true, tiebreak: negSum(s.history, g) }; return; }
      s.round++; s.res = {}; armReaction(s, g, api); return;
    }
    if (a.op !== 'press' || a.round !== s.round) fail('今は押せません');
    if (s.res[pid]) fail('押下済みです');
    if (s.phase === 'wait') s.res[pid] = { foul: true };
    else if (s.phase === 'go') {
      const ms = Number(a.ms);
      s.res[pid] = Number.isFinite(ms) && ms >= 0 && ms < 10000 ? { ms: Math.round(ms) } : { foul: true };
    } else fail('今は押せません');
    if (g.participants.every((p) => s.res[p])) finishReaction(s, g);
  },
  view: (g, pid) => { const s = g.state; return { round: s.round, phase: s.phase, goAt: s.phase === 'go' ? s.goAt : null, pressed: Object.keys(s.res), mine: s.res[pid] || null, totals: s.totals, history: s.history }; },
  restore(g, api) { const s = g.state; if (s.phase === 'wait' || s.phase === 'go') { s.res = {}; armReaction(s, g, api); } },
};
const negSum = (hist, g) => { const t = {}; g.participants.forEach((p) => (t[p] = 0)); hist.forEach((h) => g.participants.forEach((p) => (t[p] -= h.res[p] && h.res[p].ms != null ? h.res[p].ms : 5000))); return t; };
function armReaction(s, g, api) {
  s.phase = 'wait';
  const r = s.round;
  api.schedule(2000 + randInt(0, 4000), () => {
    if (s.round !== r || s.phase !== 'wait') return;
    s.phase = 'go'; s.goAt = api.now();
    api.schedule(6000, () => {
      if (s.round !== r || s.phase !== 'go') return;
      g.participants.forEach((p) => { if (!s.res[p]) s.res[p] = { timeout: true }; });
      finishReaction(s, g);
    });
  });
  // everyone fouled before signal -> resolve once the signal time passes (handled by timeout above)
}
function finishReaction(s, g) {
  if (s.phase === 'reveal') return;
  let best = null;
  g.participants.forEach((p) => { const r = s.res[p]; if (r.ms != null && (best === null || r.ms < s.res[best].ms)) best = p; });
  if (best) s.totals[best]++;
  s.history.push({ round: s.round, res: { ...s.res }, winner: best });
  s.phase = 'reveal';
}

const roulette = {
  id: 'roulette', name: '運命のルーレット', minP: 2, maxP: 8, rounds: null,
  rules: '全員の順位を完全ランダムで決定する。祈れ。',
  create(g) {
    const order = shuffle(g.participants);
    const scores = {};
    order.forEach((p, i) => (scores[p] = order.length - i));
    return { order, finished: true, final: { scores, higherBetter: true, display: Object.fromEntries(order.map((p, i) => [p, `${i + 1}位`])) } };
  },
  act() { fail('操作はありません'); },
  view: (g) => ({ order: g.state.order }),
};

const list = [giri, betrayal, dice, auction, lastcard, russian, chicken, minority, synchro, clock, memory, roulette, reaction];
const games = Object.fromEntries(list.map((g) => [g.id, g]));
const catalog = list.map((g) => ({ id: g.id, name: g.name, rules: g.rules, minP: g.minP, maxP: g.maxP, rounds: g.rounds }));
module.exports = { games, catalog };
