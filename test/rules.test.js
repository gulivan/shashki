// node test/rules.test.js
const E = require('../engine.js');
const assert = require('assert');
const S = E.nameToSq;
function pos(w, b, wk = [], bk = []) {
  const x = new Int8Array(32);
  w.forEach((n) => (x[S(n)] = 1)); b.forEach((n) => (x[S(n)] = -1));
  wk.forEach((n) => (x[S(n)] = 2)); bk.forEach((n) => (x[S(n)] = -2));
  return x;
}
const names = (ms) => ms.map(E.moveNotation).sort();

// perft from the start (known Russian draughts values)
[7, 49, 302, 1469, 7482, 37986, 190146].forEach((n, i) =>
  assert.strictEqual(E.perft(E.initialBoard(), 1, i + 1), n, 'perft ' + (i + 1)));

// man captures backwards
assert.deepStrictEqual(names(E.genMoves(pos(['d4'], ['c3']), 1)), ['d4:b2']);

// capture is mandatory, but not necessarily the longest one
let ms = names(E.genMoves(pos(['c3', 'h2'], ['d4', 'f6', 'g3']), 1));
assert.deepStrictEqual(ms, ['c3:e5:g7', 'h2:f4']);

// man promotes during a capture and continues as a king
ms = names(E.genMoves(pos(['b6'], ['c7', 'e7', 'h4'], [], []), 1));
assert.deepStrictEqual(ms, ['b6:d8:f6', 'b6:d8:g5'], 'promote mid-capture then fly');
const m = E.genMoves(pos(['b6'], ['c7', 'e7']), 1)[0];
assert.ok(m.promote);

// a king can't jump two pieces standing next to each other
ms = names(E.genMoves(pos([], ['b2', 'c3'], ['a1']), 1));
assert.deepStrictEqual(ms.filter((x) => x.includes(':')), []);

// king must land where it can continue capturing
// (a1 takes c3; only landing on e5 lets it go on to take f4)
ms = names(E.genMoves(pos([], ['c3', 'f4'], ['a1']), 1));
assert.ok(ms.every((x) => x.startsWith('a1:e5:')), 'must continue: ' + ms);

// no moves = loss is handled by search
const r = E.think(pos(['a1'], [], [], []), -1, { timeMs: 50 });
assert.strictEqual(r.move, null);

// Search must see forced replies below the root, including flying kings,
// multiple jumps and single jumps. Each line wins on the third ply.
for (const [board, side, expected] of [
  [pos(['a3', 'e3'], ['d6'], [], ['a5', 'b4']), -1, 'a5-d8'], // a3:c5:e7 d8:g5:d2
  [pos([], ['f4', 'e3', 'h2'], ['d6']), -1, 'e3-d2'], // d6:g3 h2:f4
  [pos(['c7', 'b6'], ['a7', 'e7', 'e5']), 1, 'c7-d8'], // a7:c5 d8:f6:d4:b6
]) {
  const before = board.slice();
  const result = E.think(board, side, { maxDepth: 3, timeMs: 1000 });
  assert.strictEqual(E.moveNotation(result.move), expected);
  assert.strictEqual(result.score, E.MATE - 3);
  assert.deepStrictEqual(board, before);
}

// In giveaway, blocked and empty sides both win, regardless of static mobility.
const giveaway = { variant: 'giveaway', maxDepth: 2, timeMs: 1000 };
for (const b of [pos(['a7'], ['b8']), pos([], ['b8'])]) {
  assert.strictEqual(E.think(b, 1, giveaway).score, E.MATE);
  assert.strictEqual(E.think(b, 1).score, -E.MATE);
}

// A forced final sacrifice beats preserving mobility.
const offer = E.think(pos(['c3'], ['e5']), 1, giveaway);
assert.strictEqual(E.moveNotation(offer.move), 'c3-d4');
assert.strictEqual(offer.score, E.MATE - 2);

// Whoever moves first must capture the opponent's last man on ply three.
const zugzwang = pos(['d4'], ['c7']);
for (const side of [1, -1]) {
  assert.strictEqual(E.think(zugzwang, side, giveaway).score, -E.MATE + 3);
}

// A man with two open diagonals is preferable to a stranded edge man.
const mobile = pos(['c3'], ['h6']);
assert.ok(E.evaluateGiveawayWhite(mobile) > 0);
assert.strictEqual(E.evaluateGiveawayWhite(mobile), -E.evaluateGiveawayWhite(pos(['a3'], ['f6'])));

// Analysis evaluates even the only legal move, from the mover's perspective.
for (const variant of ['classic', 'giveaway']) {
  const b = pos(['c3'], ['d4']);
  const a = E.think(b, 1, { variant, multi: true, noise: 90, maxDepth: 2 });
  assert.strictEqual(a.scores.length, 1);
  assert.strictEqual(a.scores[0].s, variant === 'classic' ? E.MATE - 1 : -E.MATE + 1);
  assert.strictEqual(a.score, a.scores[0].s);
  assert.ok(E.think(b, 1, { variant }).forced);
  const start = E.initialBoard();
  const review = E.think(start, 1, { variant, multi: true, maxDepth: 3 });
  assert.deepStrictEqual(names(review.scores.map(x => x.m)), names(E.genMoves(start, 1)));
  assert.strictEqual(review.move, review.scores[0].m);
  assert.ok(review.scores.every((x, i, a) => !i || a[i - 1].s >= x.s));
  assert.deepStrictEqual(E.think(start, 1, { variant, multi: true, maxDepth: 0 }).scores, []);
  assert.ok(!('scores' in E.think(start, 1, { variant, maxDepth: 2 })));
}

// A four-ply king cycle from a played game. Only the second return draws.
const cycle = pos(['d6', 'd2'], ['g7', 'f6', 'g5'], ['b8'], ['g1']);
const history = [];
for (let i = 0; i < 8; i++) {
  const side = i % 2 ? 1 : -1;
  const path = ['g1-a7', 'b8-c7', 'a7-g1', 'c7-b8'][i % 4];
  const move = E.genMoves(cycle, side).find(m => E.moveNotation(m) === path);
  if (i % 4 === 3) {
    const a = E.think(cycle, side, { history, multi: true, maxDepth: 1 });
    const score = a.scores.find(x => E.moveNotation(x.m) === path).s;
    assert.strictEqual(score === 0, i === 7);
  }
  history.push([...E.hashOf(cycle, side), !i]);
  E.applyMove(cycle, move);
}

console.log('rules ok');
