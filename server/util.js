'use strict';
const crypto = require('crypto');

const rid = (n = 10) => crypto.randomBytes(16).toString('base64url').replace(/[-_]/g, '').slice(0, n);
const randInt = (min, max) => crypto.randomInt(min, max + 1); // inclusive
const shuffle = (arr) => {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
};
const pick = (arr) => arr[crypto.randomInt(0, arr.length)];

// normalise free text answers for matching (シンクロゲーム etc.)
const kataToHira = (s) => s.replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
const norm = (s) => kataToHira(String(s || '').normalize('NFKC').toLowerCase().replace(/[\s　、。！!？?・ー〜~]/g, ''));

/**
 * Competition ranking (1,1,3,4).
 * scores: {pid: number}; ids: participant ids; higherBetter: boolean
 * tiebreak: optional {pid: number} (higher better) used only to split ties.
 */
function rankScores(scores, ids, higherBetter = true, tiebreak = null) {
  const key = (p) => {
    const s = Number(scores[p] || 0) * (higherBetter ? 1 : -1);
    return [s, tiebreak ? Number(tiebreak[p] || 0) : 0];
  };
  const sorted = ids.slice().sort((a, b) => {
    const ka = key(a), kb = key(b);
    return kb[0] - ka[0] || kb[1] - ka[1];
  });
  const ranks = {};
  sorted.forEach((p, i) => {
    if (i > 0) {
      const prev = sorted[i - 1];
      const kp = key(prev), kc = key(p);
      if (kp[0] === kc[0] && kp[1] === kc[1]) { ranks[p] = ranks[prev]; return; }
    }
    ranks[p] = i + 1;
  });
  return ranks;
}

class GameError extends Error {}
const fail = (msg) => { throw new GameError(msg); };

module.exports = { rid, randInt, shuffle, pick, norm, rankScores, GameError, fail };
