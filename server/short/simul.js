'use strict';
// Generic "everyone submits secretly, then reveal" round engine.
const { fail } = require('../util');

function simul(def) {
  return {
    ...def,
    kind: 'simul',
    create(g, api) {
      const s = { round: 1, phase: 'input', subs: {}, history: [], totals: {} };
      g.participants.forEach((p) => (s.totals[p] = 0));
      if (def.init) def.init(s, g, api);
      if (def.onRound) def.onRound(s, g, api);
      return s;
    },
    act(g, pid, a, api) {
      const s = g.state;
      if (a.op === 'submit') {
        if (s.phase !== 'input') fail('今は入力できません');
        if (a.round !== s.round) fail('ラウンドが違います');
        if (s.subs[pid] !== undefined) fail('回答済みです');
        const v = def.validate(s, g, pid, a.value);
        s.subs[pid] = v;
        if (g.participants.every((p) => s.subs[p] !== undefined)) {
          const { points, summary } = def.score(s, g, s.subs);
          g.participants.forEach((p) => (s.totals[p] += points[p] || 0));
          s.history.push({ round: s.round, subs: { ...s.subs }, points, summary, info: s.info || null });
          s.phase = 'reveal';
        }
      } else if (a.op === 'next') {
        if (s.phase !== 'reveal' || a.round !== s.round) return; // idempotent
        if (s.round >= g.rounds) {
          s.finished = true;
          s.final = def.finalScores ? def.finalScores(s, g) : { scores: { ...s.totals }, higherBetter: def.higherBetter !== false };
          return;
        }
        s.round += 1;
        s.phase = 'input';
        s.subs = {};
        if (def.onRound) def.onRound(s, g, api);
      } else fail('不明な操作');
    },
    view(g, pid) {
      const s = g.state;
      return {
        round: s.round,
        phase: s.phase,
        submitted: Object.keys(s.subs),
        mySub: s.subs[pid] === undefined ? null : s.subs[pid],
        input: def.inputFor(s, g, pid),
        info: s.info || null,
        history: s.history,
        totals: s.totals,
        extra: def.extraView ? def.extraView(s, g, pid) : null,
      };
    },
  };
}

const intIn = (v, min, max) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) fail(`${min}〜${max}の整数を入力してください`);
  return n;
};

// unique maximum winner (ギリギリ数字 / 最後の1枚)
function uniqueMax(subs, ids) {
  const cnt = {};
  ids.forEach((p) => (cnt[subs[p]] = (cnt[subs[p]] || 0) + 1));
  let best = null;
  ids.forEach((p) => {
    if (cnt[subs[p]] === 1 && (best === null || subs[p] > subs[best])) best = p;
  });
  return best;
}

module.exports = { simul, intIn, uniqueMax };
