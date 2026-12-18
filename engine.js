/*
 * Russian draughts engine: rules + alpha-beta search.
 * Works in the browser (main thread / Web Worker) and in Node (for tests).
 *
 * Board: 32 dark squares, index = row*4 + (col>>1), row 0 is rank 8 (top).
 * Pieces: 1 white man, 2 white king, -1 black man, -2 black king, 0 empty.
 * White starts at the bottom (rows 5..7) and moves up. White moves first.
 *
 * Rules implemented (official Russian draughts):
 *  - men move forward diagonally, capture both forward and backward;
 *  - kings are "flying": move and capture along a whole diagonal;
 *  - capturing is mandatory, but any capture sequence may be chosen
 *    (no "capture the maximum" rule);
 *  - captured pieces are removed only after the move ("Turkish strike"):
 *    they block the path and cannot be jumped twice;
 *  - a man reaching the last row during a capture becomes a king at once
 *    and continues capturing as a king;
 *  - a king that can continue capturing must land on a square that allows it;
 *  - a side with no legal moves loses.
 */
(function (root) {
  'use strict';

  const DIRS = [[-1, -1], [-1, 1], [1, -1], [1, 1]];
  const SQ_RC = [];
  const RC_SQ = new Int8Array(64).fill(-1);
  for (let r = 0; r < 8; r++)
    for (let c = 0; c < 8; c++)
      if ((r + c) & 1) {
        RC_SQ[r * 8 + c] = SQ_RC.length;
        SQ_RC.push([r, c]);
      }

  // RAYS[sq][d] = squares along direction d
  const RAYS = SQ_RC.map(([r, c]) =>
    DIRS.map(([dr, dc]) => {
      const out = [];
      let rr = r + dr, cc = c + dc;
      while (rr >= 0 && rr < 8 && cc >= 0 && cc < 8) {
        out.push(RC_SQ[rr * 8 + cc]);
        rr += dr; cc += dc;
      }
      return out;
    })
  );

  const rowOf = (sq) => SQ_RC[sq][0];
  const colOf = (sq) => SQ_RC[sq][1];
  const isPromoRow = (sq, side) => (side > 0 ? rowOf(sq) === 0 : rowOf(sq) === 7);

  function sqName(sq) {
    const [r, c] = SQ_RC[sq];
    return 'abcdefgh'[c] + (8 - r);
  }
  function nameToSq(n) {
    const c = n.charCodeAt(0) - 97, r = 8 - (+n[1]);
    return RC_SQ[r * 8 + c];
  }

  function initialBoard() {
    const b = new Int8Array(32);
    for (let i = 0; i < 12; i++) b[i] = -1;
    for (let i = 20; i < 32; i++) b[i] = 1;
    return b;
  }

  // ---------------- move generation ----------------

  function genCapturesFrom(b, from, out) {
    const piece = b[from];
    const side = piece > 0 ? 1 : -1;
    b[from] = 0; // the moving piece may pass over its own start square
    const path = [from];
    const caps = [];

    // returns true if at least one capture was made from `sq`
    function dfs(sq, king, mask, sink) {
      let any = false;
      for (let d = 0; d < 4; d++) {
        const ray = RAYS[sq][d];
        if (!king) {
          if (ray.length < 2) continue;
          const m = ray[0], l = ray[1];
          if (b[m] * side < 0 && !((mask >>> m) & 1) && b[l] === 0) {
            any = true;
            path.push(l); caps.push(m);
            const promo = isPromoRow(l, side);
            const sub = [];
            dfs(l, promo, mask | (1 << m), sub);
            for (const mv of sub) sink.push(mv);
            path.pop(); caps.pop();
          }
        } else {
          let i = 0;
          while (i < ray.length && b[ray[i]] === 0) i++;
          if (i >= ray.length) continue;
          const m = ray[i];
          if (b[m] * side > 0 || ((mask >>> m) & 1)) continue;
          const nmask = mask | (1 << m);
          const cont = [], term = [];
          caps.push(m);
          for (let j = i + 1; j < ray.length && b[ray[j]] === 0; j++) {
            const l = ray[j];
            any = true;
            path.push(l);
            const sub = [];
            if (dfs(l, true, nmask, sub)) cont.push(...sub);
            else term.push(...sub);
            path.pop();
          }
          caps.pop();
          // must choose a landing square that allows continuing, if any
          for (const mv of cont.length ? cont : term) sink.push(mv);
        }
      }
      if (!any && caps.length) {
        sink.push({
          from,
          to: sq,
          path: path.slice(),
          caps: caps.slice(),
          cv: caps.map((c) => b[c]),
          mask,
          promote: king && Math.abs(piece) === 1,
        });
      }
      return any;
    }

    dfs(from, Math.abs(piece) === 2, 0, out);
    b[from] = piece;
  }

  function genMoves(b, side) {
    const caps = [];
    for (let sq = 0; sq < 32; sq++) if (b[sq] * side > 0) genCapturesFrom(b, sq, caps);
    if (caps.length) {
      // drop duplicates (same from, to and captured set reached by different paths)
      const seen = new Set();
      const out = [];
      for (const m of caps) {
        const k = m.from + ':' + m.to + ':' + (m.mask >>> 0);
        if (!seen.has(k)) { seen.add(k); out.push(m); }
      }
      return out;
    }
    const out = [];
    for (let sq = 0; sq < 32; sq++) {
      const p = b[sq];
      if (p * side <= 0) continue;
      if (p === 1 || p === -1) {
        const d0 = side > 0 ? 0 : 2;
        for (let d = d0; d < d0 + 2; d++) {
          const ray = RAYS[sq][d];
          if (ray.length && b[ray[0]] === 0)
            out.push({ from: sq, to: ray[0], path: [sq, ray[0]], caps: [], cv: [], mask: 0, promote: isPromoRow(ray[0], side) });
        }
      } else {
        for (let d = 0; d < 4; d++)
          for (const t of RAYS[sq][d]) {
            if (b[t] !== 0) break;
            out.push({ from: sq, to: t, path: [sq, t], caps: [], cv: [], mask: 0, promote: false });
          }
      }
    }
    return out;
  }

  function hasCapture(b, side) {
    for (let sq = 0; sq < 32; sq++) {
      const p = b[sq];
      if (p * side <= 0) continue;
      const king = p === 2 || p === -2;
      for (let d = 0; d < 4; d++) {
        const ray = RAYS[sq][d];
        if (!king) {
          if (ray.length >= 2 && b[ray[0]] * side < 0 && b[ray[1]] === 0) return true;
        } else {
          let i = 0;
          while (i < ray.length && b[ray[i]] === 0) i++;
          if (i + 1 < ray.length && b[ray[i]] * side < 0 && b[ray[i + 1]] === 0) return true;
        }
      }
    }
    return false;
  }

  function applyMove(b, m) {
    const p = b[m.from];
    b[m.from] = 0;
    for (const c of m.caps) b[c] = 0;
    b[m.to] = m.promote ? p * 2 : p;
  }

  function moveNotation(m) {
    return m.path.map(sqName).join(m.caps.length ? ':' : '-');
  }

  // ---------------- hashing ----------------

  let seed = 0x9e3779b9;
  function rnd32() {
    seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5;
    return seed | 0;
  }
  const pIdx = (p) => (p === 1 ? 0 : p === 2 ? 1 : p === -1 ? 2 : 3);
  const Z1 = new Int32Array(32 * 4), Z2 = new Int32Array(32 * 4);
  for (let i = 0; i < 128; i++) { Z1[i] = rnd32(); Z2[i] = rnd32(); }
  const ZS1 = rnd32(), ZS2 = rnd32();

  function hashOf(b, side) {
    let h1 = 0, h2 = 0;
    for (let sq = 0; sq < 32; sq++)
      if (b[sq]) { const k = sq * 4 + pIdx(b[sq]); h1 ^= Z1[k]; h2 ^= Z2[k]; }
    if (side < 0) { h1 ^= ZS1; h2 ^= ZS2; }
    return [h1, h2];
  }

  // ---------------- evaluation ----------------

  const MAN = 100, KING = 290;
  const ADV = [0, 3, 6, 10, 15, 22, 34, 0]; // by rows advanced
  const MAIN_DIAG = new Set(['a1', 'b2', 'c3', 'd4', 'e5', 'f6', 'g7', 'h8'].map(nameToSq));
  const DOUBLE_DIAG = new Set(
    ['a7', 'b8', 'b6', 'c7', 'c5', 'd6', 'd4', 'e5', 'e3', 'f4', 'f2', 'g3', 'g1', 'h2'].map(nameToSq)
  );
  const W_GUARD = new Map([[nameToSq('c1'), 8], [nameToSq('e1'), 8], [nameToSq('a1'), 2], [nameToSq('g1'), 4]]);
  const CENTER = new Set(['c3', 'e3', 'd4', 'f4', 'c5', 'e5', 'd6', 'f6'].map(nameToSq));
  const STRONG_CENTER = new Set(['d4', 'e5', 'c5', 'f4'].map(nameToSq));

  // Men score from White's perspective. Rotate the board for Black.
  // Keep the c1/f8 guard and mobility valuable in the opening, then
  // shift the emphasis to advancement as the board empties.
  const menByCount = Array.from({ length: 33 }, (_, total) => {
    const advance = total < 10 ? 1.5 : total === 10 ? 1 : total < 16 ? 0.5 : 0;
    const guard = total < 10 ? 0.5 : total === 10 ? 1 : total < 16 ? 1.5 : 2;
    return SQ_RC.map(([r, c], sq) =>
      ADV[7 - r] * advance
      + (CENTER.has(sq) ? (STRONG_CENTER.has(sq) ? 7 : 4) : 0)
      - (c === 0 || c === 7 ? 3 : 0) + (W_GUARD.get(sq) || 0) * guard
      + (sq === nameToSq('c1') ? 12 : 0));
  });
  const kingTable = SQ_RC.map((_, sq) =>
    (MAIN_DIAG.has(sq) ? 18 : 0) + (DOUBLE_DIAG.has(sq) ? 6 : 0));

  function evaluateWhite(b) {
    let wm = 0, wk = 0, bm = 0, bk = 0;
    for (let sq = 0; sq < 32; sq++) {
      const p = b[sq];
      if (p === 1) wm++; else if (p === 2) wk++; else if (p === -1) bm++; else if (p === -2) bk++;
    }
    const total = wm + wk + bm + bk;
    const table = menByCount[total];
    let s = MAN * (wm - bm) + KING * (wk - bk);
    for (let sq = 0; sq < 32; sq++) {
      const p = b[sq];
      if (p === 1) s += table[sq];
      else if (p === -1) s -= table[31 - sq];
      else if (p === 2) s += kingTable[sq];
      else if (p === -2) s -= kingTable[sq];
    }

    s += 4 * (countMoves(b, 1) - countMoves(b, -1));
    // trading down while ahead is good
    const wMat = wm + 3 * wk, bMat = bm + 3 * bk;
    if (wMat !== bMat) {
      const lead = wMat > bMat ? 1 : -1;
      s += lead * (24 - total) * 3;
    }

    // well-known drawn endings with kings only
    if (wm + bm === 0 && wk && bk) {
      const strong = Math.max(wk, bk), weak = Math.min(wk, bk);
      if (strong <= 2 || weak >= 2) return s / 16;
      if (strong === 3 && weak === 1) {
        const weakSide = wk === 1 ? 2 : -2;
        for (let sq = 0; sq < 32; sq++)
          if (b[sq] === weakSide && MAIN_DIAG.has(sq)) return s / 16;
      }
    }
    return s;
  }

  /*
   * In giveaway, having a choice of moves helps set up the final sacrifice.
   * Reward free diagonals and penalize stranded men, especially on the rim.
   * Search handles the actual win by losing or blocking every piece.
   */
  const GW = { king: 60, man: 12, mob: 24, blocked: 64, edge: 120 };
  function evaluateGiveawayWhite(b) {
    let score = 0;
    for (let sq = 0; sq < 32; sq++) {
      const p = b[sq];
      if (!p) continue;
      const rays = RAYS[sq];
      if (p === 1 || p === -1) {
        const d = p > 0 ? 0 : 2;
        const left = rays[d], right = rays[d + 1];
        const moves = (left.length && b[left[0]] === 0 ? 1 : 0)
                    + (right.length && b[right[0]] === 0 ? 1 : 0);
        const edge = !left.length || !right.length;
        score += p * (GW.man + (moves ? moves * GW.mob : -GW.blocked) - (edge ? GW.edge : 0));
      } else {
        let moves = 0;
        for (const ray of rays) if (ray.length && b[ray[0]] === 0) moves += 2;
        score += (p > 0 ? 1 : -1) * (GW.king + moves * GW.mob);
      }
    }
    return score;
  }

  function countMoves(b, side) {
    let n = 0;
    for (let sq = 0; sq < 32; sq++) {
      const p = b[sq];
      if (p * side <= 0) continue;
      if (p === 1 || p === -1) {
        const d0 = side > 0 ? 0 : 2;
        for (let d = d0; d < d0 + 2; d++) { const r = RAYS[sq][d]; if (r.length && b[r[0]] === 0) n++; }
      } else {
        for (let d = 0; d < 4; d++) { const r = RAYS[sq][d]; if (r.length && b[r[0]] === 0) n += 2; }
      }
    }
    return n;
  }

  // ---------------- search ----------------

  const MATE = 30000;
  const TT_BITS = 20, TT_SIZE = 1 << TT_BITS, TT_MASK = TT_SIZE - 1;
  const ttK = new Int32Array(TT_SIZE), ttS = new Int32Array(TT_SIZE);
  const ttD = new Int8Array(TT_SIZE), ttF = new Int8Array(TT_SIZE);
  const ttMF = new Int8Array(TT_SIZE).fill(-1), ttMT = new Int8Array(TT_SIZE), ttMM = new Int32Array(TT_SIZE);
  const EXACT = 1, LOWER = 2, UPPER = 3;

  const MAX_PLY = 128;
  let B, side, h1, h2, nodes, deadline, stopped;
  let multi = false, giveaway = false, evalWhite = evaluateWhite, ttVariant = 'classic';
  const H1 = new Int32Array(1024), H2 = new Int32Array(1024), IRR = new Int32Array(1024);
  let sp = 0;
  const killers = Array.from({ length: MAX_PLY }, () => [null, null]);
  const hist = new Int32Array(2 * 32 * 32);

  function make(m) {
    const p = B[m.from];
    let k = m.from * 4 + pIdx(p); h1 ^= Z1[k]; h2 ^= Z2[k];
    B[m.from] = 0;
    for (let i = 0; i < m.caps.length; i++) {
      const c = m.caps[i];
      k = c * 4 + pIdx(m.cv[i]); h1 ^= Z1[k]; h2 ^= Z2[k];
      B[c] = 0;
    }
    const np = m.promote ? p * 2 : p;
    B[m.to] = np;
    k = m.to * 4 + pIdx(np); h1 ^= Z1[k]; h2 ^= Z2[k];
    side = -side; h1 ^= ZS1; h2 ^= ZS2;
    const irreversible = m.caps.length > 0 || p === 1 || p === -1;
    H1[sp] = h1; H2[sp] = h2; IRR[sp] = irreversible ? sp : IRR[sp - 1];
    sp++;
  }

  function unmake(m) {
    sp--;
    side = -side; h1 ^= ZS1; h2 ^= ZS2;
    const np = B[m.to];
    let k = m.to * 4 + pIdx(np); h1 ^= Z1[k]; h2 ^= Z2[k];
    B[m.to] = 0;
    for (let i = 0; i < m.caps.length; i++) {
      const c = m.caps[i];
      B[c] = m.cv[i];
      k = c * 4 + pIdx(m.cv[i]); h1 ^= Z1[k]; h2 ^= Z2[k];
    }
    const p = m.promote ? np / 2 : np;
    B[m.from] = p;
    k = m.from * 4 + pIdx(p); h1 ^= Z1[k]; h2 ^= Z2[k];
  }

  function isDrawByRule() {
    const cur = sp - 1, base = IRR[cur];
    if (cur - base >= 30) return true; // 15 moves of kings only, no captures
    // Review must distinguish a second occurrence from a claimable draw.
    // Keep the existing cycle shortcut in ordinary play.
    let needed = multi ? 2 : 1;
    for (let i = cur - 2; i >= base; i -= 2)
      if (H1[i] === h1 && H2[i] === h2 && --needed === 0) return true;
    return false;
  }

  const sameMove = (m, f, t, mask) => m.from === f && m.to === t && (m.mask | 0) === mask;

  function orderMoves(moves, ply, tf, tt, tm) {
    const sIdx = side > 0 ? 0 : 1024;
    const kl = killers[ply];
    for (const m of moves) {
      let sc;
      if (tf >= 0 && sameMove(m, tf, tt, tm)) sc = 1e9;
      else if (m.caps.length) sc = 1e6 + m.caps.length * 1000 + (m.promote ? 500 : 0) + m.cv.reduce((a, v) => a + (v === 2 || v === -2 ? 200 : 0), 0);
      else {
        sc = hist[sIdx + m.from * 32 + m.to];
        if (m.promote) sc += 5e5;
        if (kl[0] && kl[0].from === m.from && kl[0].to === m.to) sc += 4e5;
        else if (kl[1] && kl[1].from === m.from && kl[1].to === m.to) sc += 3e5;
      }
      m.sc = sc;
    }
    if (giveaway || moves.length > 12) {
      moves.sort((a, b) => b.sc - a.sc);
      return;
    }
    // Stable insertion sort for short lists.
    for (let i = 1; i < moves.length; i++) {
      const m = moves[i];
      let j = i;
      while (j && moves[j - 1].sc < m.sc) {
        moves[j] = moves[j - 1];
        j--;
      }
      moves[j] = m;
    }
  }

  // With four squares per row, a diagonal step shifts by 4, or by
  // 3/5 on the alternating rows. Mask out wraparound at files a and h.
  const nw = x => ((x & 0x0f0f0f0f) >>> 4) | ((x & 0xe0e0e0e0) >>> 5);
  const ne = x => ((x & 0xf0f0f0f0) >>> 4) | ((x & 0x07070707) >>> 3);
  const sw = x => ((x & 0x0f0f0f0f) << 4) | ((x & 0xe0e0e0e0) << 3);
  const se = x => ((x & 0xf0f0f0f0) << 4) | ((x & 0x07070707) << 5);
  function jumpers(enemy, empty) {
    return nw(enemy & nw(empty)) | ne(enemy & ne(empty))
      | sw(enemy & sw(empty)) | se(enemy & se(empty));
  }

  // Search only needs from/to and captured pieces, never notation.
  // Sort references in a separate list per ply. Scores are scratch
  // values used only during sorting, before any recursive calls.
  const lists = Array.from({ length: MAX_PLY }, () => []);
  const steps = [1, -1, 2].map(p => RAYS.map((rays, from) => {
    const out = [];
    for (let d = 0; d < 4; d++) {
      if (p === 1 && d >= 2 || p === -1 && d < 2) continue;
      for (const to of rays[d]) {
        out.push({ from, to, caps: [], cv: [], mask: 0, promote: p !== 2 && isPromoRow(to, p), sc: 0 });
        if (p !== 2) break;
      }
    }
    return out;
  }));

  // Most jumps are single captures. Cache those too, falling back to
  // the rules generator for promotion, multiple targets or continuations.
  const jumps = [1, -1].map(side => RAYS.map((rays, from) => rays
    .filter(ray => ray.length >= 2)
    .map(([c, to]) => ({ from, to, caps: [c], cv: [-side], mask: 1 << c, promote: false, sc: 0 }))));

  function classicMoves(ply, depth) {
    const out = lists[ply];
    out.length = 0;
    let us = 0, them = 0, kings = 0;
    for (let sq = 0; sq < 32; sq++) {
      const p = B[sq] * side;
      if (p > 0) us |= 1 << sq;
      else if (p < 0) them |= 1 << sq;
      if (p === 2 || p === -2) kings |= 1 << sq;
    }
    const empty = ~(us | them);
    let sources = us & (jumpers(them, empty) | kings);
    while (sources) {
      const sq = 31 - Math.clz32(sources & -sources);
      let single = null;
      if (!(kings & (1 << sq))) {
        for (const m of jumps[side === 1 ? 0 : 1][sq]) {
          if (!(them & m.mask) || B[m.to]) continue;
          if (single || (kings & m.mask) || isPromoRow(m.to, side)
              || (jumpers(them & ~m.mask, empty | (1 << sq)) & (1 << m.to))) {
            single = null;
            break;
          }
          single = m;
        }
      }
      if (single) out.push(single);
      else genCapturesFrom(B, sq, out);
      sources &= sources - 1;
    }
    // A flying king can reach the same position along several paths.
    // Count that as one reply for the forced-move extension.
    if (out.length) {
      for (let i = out.length - 1; i > 0; i--) {
        const m = out[i];
        for (let j = i - 1; j >= 0 && out[j].from === m.from; j--) {
          if (sameMove(out[j], m.from, m.to, m.mask)) {
            out.splice(i, 1);
            break;
          }
        }
      }
      return out;
    }
    // null means a quiet leaf with a legal move. An empty list still
    // means a loss, even at the quiescence horizon.
    const leaf = depth < 0 || (depth === 0 && !(them & jumpers(us, empty))
      && (!(them & kings) || !hasCapture(B, -side)));
    sources = us & (kings | (side > 0 ? sw(empty) | se(empty) : nw(empty) | ne(empty)));
    const forward = steps[side === 1 ? 0 : 1];
    while (sources) {
      const sq = 31 - Math.clz32(sources & -sources);
      sources &= sources - 1;
      if (!(kings & (1 << sq))) {
        if (leaf) return null;
        for (const m of forward[sq]) if (!B[m.to]) out.push(m);
      } else {
        let i = 0;
        for (const ray of RAYS[sq]) {
          for (let j = 0; j < ray.length; j++) {
            if (B[ray[j]]) break;
            if (leaf) return null;
            out.push(steps[2][sq][i + j]);
          }
          i += ray.length;
        }
      }
    }
    return out;
  }

  function search(depth, alpha, beta, ply) {
    if ((++nodes & 2047) === 0 && Date.now() > deadline) stopped = true;
    if (stopped) return 0;
    if (ply > 0 && isDrawByRule()) return 0;

    // Classic probes the transposition table before generating moves.
    let moves;
    if (giveaway) {
      moves = genMoves(B, side);
      if (!moves.length) return MATE - ply;
      if (ply >= MAX_PLY - 1) return side * evalWhite(B);
      if (depth <= 0 && !moves[0].caps.length && (depth < 0 || !hasCapture(B, -side)))
        return side * evalWhite(B);
    }

    const idx = h1 & TT_MASK;
    let tf = -1, tt = 0, tm = 0;
    if (ttK[idx] === h2) {
      tf = ttMF[idx]; tt = ttMT[idx]; tm = ttMM[idx];
      if (ttD[idx] >= depth && ply > 0) {
        let s = ttS[idx];
        if (s > MATE - 500) s -= ply; else if (s < -MATE + 500) s += ply;
        const f = ttF[idx];
        if (f === EXACT || (f === LOWER && s >= beta) || (f === UPPER && s <= alpha)) return s;
      }
    }

    if (!giveaway) {
      moves = classicMoves(ply, depth);
      if (!moves) return side * evalWhite(B);
      if (!moves.length) return -MATE + ply;
      if (ply >= MAX_PLY - 1) return side * evalWhite(B);
    }
    const forced = moves[0].caps.length > 0;
    // single reply or capture sequence: don't spend depth on it
    const ext = moves.length === 1 && ply < 40 ? 1 : 0;
    if (giveaway || moves.length > 1) orderMoves(moves, ply, tf, tt, tm);

    const a0 = alpha;
    let best = -Infinity, bestM = moves[0];
    for (let i = 0; i < moves.length; i++) {
      const m = moves[i];
      make(m);
      const nd = depth - 1 + ext;
      let s;
      if (i === 0) s = -search(nd, -beta, -alpha, ply + 1);
      else {
        // late move reduction for quiet moves
        let r = 0;
        if (!forced && depth >= 3 && i >= 4 && !m.promote) r = 1;
        s = -search(nd - r, -alpha - 1, -alpha, ply + 1);
        if (s > alpha && (r || s < beta)) s = -search(nd, -beta, -alpha, ply + 1);
      }
      unmake(m);
      if (stopped) return 0;
      if (s > best) { best = s; bestM = m; }
      if (s > alpha) alpha = s;
      if (alpha >= beta) {
        if (!m.caps.length) {
          const kl = killers[ply];
          if (!kl[0] || kl[0].from !== m.from || kl[0].to !== m.to) { kl[1] = kl[0]; kl[0] = m; }
          hist[(side > 0 ? 0 : 1024) + m.from * 32 + m.to] += depth * depth;
        }
        break;
      }
    }

    let st = best;
    if (st > MATE - 500) st += ply; else if (st < -MATE + 500) st -= ply;
    ttK[idx] = h2; ttS[idx] = st; ttD[idx] = Math.max(-128, Math.min(127, depth));
    ttF[idx] = best <= a0 ? UPPER : best >= beta ? LOWER : EXACT;
    ttMF[idx] = bestM.from; ttMT[idx] = bestM.to; ttMM[idx] = bestM.mask | 0;
    return best;
  }

  /**
   * Find the best move.
   * opts: { variant: "classic" | "giveaway", timeMs, maxDepth, noise, multi, history: [[h1,h2,irreversible], ...] }
   * multi: score every root move with a full window (for game analysis); the result gets
   * `scores`: [{ m, s }] best first, all from the last completed iteration.
   * Ignores noise. An empty list means no moves or no completed iteration.
   * history lists previous positions of the game (oldest first), used for repetition draws.
   */
  function think(board, toMove, opts = {}) {
    const timeMs = opts.timeMs ?? 1500;
    const maxDepth = opts.maxDepth ?? 64;
    multi = !!opts.multi;
    const noise = multi ? 0 : opts.noise ?? 0;
    const variant = opts.variant === 'giveaway' ? 'giveaway' : 'classic';
    giveaway = variant === 'giveaway';
    evalWhite = giveaway ? evaluateGiveawayWhite : evaluateWhite;
    const mode = multi ? variant + '-review' : variant;
    if (mode !== ttVariant) { ttK.fill(0); ttMF.fill(-1); ttVariant = mode; } // evaluation or draw rules changed

    B = Int8Array.from(board);
    side = toMove;
    [h1, h2] = hashOf(B, side);
    // load game history for repetition detection
    sp = 0;
    const hs = opts.history || [];
    for (const [a, b2, irr] of hs) {
      H1[sp] = a; H2[sp] = b2; IRR[sp] = irr || sp === 0 ? sp : IRR[sp - 1]; sp++;
    }
    H1[sp] = h1; H2[sp] = h2; IRR[sp] = sp === 0 || opts.lastIrreversible ? sp : IRR[sp - 1]; sp++;

    const rootMoves = genMoves(B, side);
    if (!rootMoves.length) {
      const result = { move: null, score: giveaway ? MATE : -MATE, depth: 0 };
      if (multi) result.scores = [];
      return result;
    }
    if (rootMoves.length === 1 && !multi) return { move: rootMoves[0], score: 0, depth: 0, forced: true };

    nodes = 0; stopped = false;
    deadline = Date.now() + timeMs;
    hist.fill(0);
    for (const k of killers) { k[0] = k[1] = null; }

    // weak levels: score every root move at a small depth and pick with noise
    if (noise > 0) {
      const scored = rootMoves.map((m) => {
        make(m);
        const s = -search(maxDepth - 1, -MATE, MATE, 1);
        unmake(m);
        return { m, s: s + (Math.random() * 2 - 1) * noise };
      });
      scored.sort((a, b) => b.s - a.s);
      return { move: scored[0].m, score: scored[0].s, depth: maxDepth, nodes };
    }

    let bestMove = rootMoves[0], bestScore = 0, done = 0;
    let scores = null;
    const startT = Date.now();
    for (let depth = 1; depth <= maxDepth; depth++) {
      let alpha = -MATE - 1, beta = MATE + 1;
      const idx = h1 & TT_MASK;
      let tf = -1, tt = 0, tm = 0;
      if (ttK[idx] === h2) { tf = ttMF[idx]; tt = ttMT[idx]; tm = ttMM[idx]; }
      // keep the previous best first
      orderMoves(rootMoves, 0, bestMove.from, bestMove.to, bestMove.mask | 0);
      if (tf >= 0 && depth === 1) orderMoves(rootMoves, 0, tf, tt, tm);

      let iterBest = null, iterScore = -Infinity;
      const iterScores = multi ? [] : null;
      for (let i = 0; i < rootMoves.length; i++) {
        const m = rootMoves[i];
        make(m);
        let s;
        if (i === 0 || multi) s = -search(depth - 1, -MATE - 1, MATE + 1, 1);
        else {
          s = -search(depth - 1, -alpha - 1, -alpha, 1);
          if (!stopped && s > alpha) s = -search(depth - 1, -beta, -alpha, 1);
        }
        unmake(m);
        if (stopped) break;
        if (multi) iterScores.push({ m, s });
        if (s > iterScore) { iterScore = s; iterBest = m; }
        if (s > alpha) alpha = s;
      }
      if (multi) {
        // only a complete iteration gives comparable scores for every move
        if (stopped) break;
        scores = iterScores.sort((a, b) => b.s - a.s);
        bestMove = scores[0].m;
        bestScore = scores[0].s;
      } else if (iterBest) {
        // a partially searched iteration is still usable: its first move was the previous best
        bestMove = iterBest; bestScore = iterScore;
      }
      if (stopped) break;
      done = depth;
      if (Math.abs(bestScore) > MATE - 500) break; // forced win/loss found
      // don't start an iteration we likely can't finish
      if (Date.now() - startT > timeMs * 0.55) break;
    }
    const result = { move: bestMove, score: bestScore, depth: done, nodes };
    if (multi) result.scores = scores || [];
    return result;
  }

  // perft for tests
  function perft(b, s, depth) {
    if (depth === 0) return 1;
    const ms = genMoves(b, s);
    if (depth === 1) return ms.length;
    let n = 0;
    for (const m of ms) {
      const c = Int8Array.from(b);
      applyMove(c, m);
      n += perft(c, -s, depth - 1);
    }
    return n;
  }

  const api = {
    SQ_RC, RC_SQ, sqName, nameToSq, initialBoard, genMoves, applyMove, moveNotation,
    hashOf, evaluateWhite, evaluateGiveawayWhite, GW, think, perft, hasCapture, MATE,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Engine = api;
})(typeof self !== 'undefined' ? self : globalThis);
