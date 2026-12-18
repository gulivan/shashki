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
  const B_GUARD = new Map([[nameToSq('f8'), 8], [nameToSq('d8'), 8], [nameToSq('h8'), 2], [nameToSq('b8'), 4]]);
  const CENTER = new Set(['c3', 'e3', 'd4', 'f4', 'c5', 'e5', 'd6', 'f6'].map(nameToSq));
  const STRONG_CENTER = new Set(['d4', 'e5', 'c5', 'f4'].map(nameToSq));

  // static score from White's point of view
  function evaluateWhite(b) {
    let wm = 0, wk = 0, bm = 0, bk = 0;
    for (let sq = 0; sq < 32; sq++) {
      const p = b[sq];
      if (p === 1) wm++; else if (p === 2) wk++; else if (p === -1) bm++; else if (p === -2) bk++;
    }
    const total = wm + wk + bm + bk;
    const endW = total <= 10 ? 2 : total <= 16 ? 1.5 : 1;
    const guardW = total >= 16 ? 1 : total >= 10 ? 0.5 : 0;

    let s = MAN * (wm - bm) + KING * (wk - bk);
    for (let sq = 0; sq < 32; sq++) {
      const p = b[sq];
      if (!p) continue;
      const r = rowOf(sq), c = colOf(sq);
      if (p === 1) {
        s += ADV[7 - r] * endW;
        if (CENTER.has(sq)) s += STRONG_CENTER.has(sq) ? 7 : 4;
        if (c === 0 || c === 7) s -= 3;
        const g = W_GUARD.get(sq); if (g) s += g * guardW;
      } else if (p === -1) {
        s -= ADV[r] * endW;
        if (CENTER.has(sq)) s -= STRONG_CENTER.has(sq) ? 7 : 4;
        if (c === 0 || c === 7) s += 3;
        const g = B_GUARD.get(sq); if (g) s -= g * guardW;
      } else {
        const k = (MAIN_DIAG.has(sq) ? 18 : 0) + (DOUBLE_DIAG.has(sq) ? 6 : 0);
        s += p > 0 ? k : -k;
      }
    }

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
   * Giveaway (поддавки): same moves, but a side that cannot move — every piece
   * lost or blocked — wins. Fewer own pieces is good, kings are a liability
   * (hard to give away, they capture everything), far-advanced men tend to
   * turn into kings, and having few moves is close to winning.
   */
  const GW = { king: 180, adv: 0.5, mobLate: 6, mobEarly: 3 };
  function evaluateGiveawayWhite(b) {
    let s = 0, total = 0;
    for (let sq = 0; sq < 32; sq++) {
      const p = b[sq];
      if (!p) continue;
      total++;
      if (p === 1) s -= 100 + ADV[7 - rowOf(sq)] * GW.adv;
      else if (p === -1) s += 100 + ADV[rowOf(sq)] * GW.adv;
      else if (p === 2) s -= GW.king;
      else s += GW.king;
    }
    // mobility: the side with fewer moves is closer to being blocked, which wins
    const wMob = countMoves(b, 1), bMob = countMoves(b, -1);
    s += (bMob - wMob) * (total <= 12 ? GW.mobLate : GW.mobEarly);
    return s;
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
  let giveaway = false, evalWhite = evaluateWhite, ttVariant = 'classic';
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
    for (let i = cur - 2; i >= base; i -= 2) if (H1[i] === h1 && H2[i] === h2) return true;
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
    moves.sort((a, b) => b.sc - a.sc);
  }

  function search(depth, alpha, beta, ply) {
    if ((++nodes & 2047) === 0 && Date.now() > deadline) stopped = true;
    if (stopped) return 0;
    if (ply > 0 && isDrawByRule()) return 0;

    const moves = genMoves(B, side);
    if (!moves.length) return giveaway ? MATE - ply : -MATE + ply;
    if (ply >= MAX_PLY - 1) return side * evalWhite(B);

    const forced = moves[0].caps.length > 0;
    if (depth <= 0 && !forced) {
      // quiet position: stand pat, but look one ply deeper if the opponent threatens a capture
      const stand = side * evalWhite(B);
      if (depth < 0 || !hasCapture(B, -side)) return stand;
      depth = 0; // children get depth -1: they resolve captures, then stop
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

    // single reply or capture sequence: don't spend depth on it
    const ext = moves.length === 1 && ply < 40 ? 1 : 0;
    orderMoves(moves, ply, tf, tt, tm);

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
   * opts: { variant: "classic" | "giveaway", timeMs, maxDepth, noise, history: [[h1,h2,irreversible], ...] }
   * history lists previous positions of the game (oldest first), used for repetition draws.
   */
  function think(board, toMove, opts = {}) {
    const timeMs = opts.timeMs ?? 1500;
    const maxDepth = opts.maxDepth ?? 64;
    const noise = opts.noise ?? 0;
    const variant = opts.variant === 'giveaway' ? 'giveaway' : 'classic';
    giveaway = variant === 'giveaway';
    evalWhite = giveaway ? evaluateGiveawayWhite : evaluateWhite;
    if (variant !== ttVariant) { ttK.fill(0); ttMF.fill(-1); ttVariant = variant; } // scores mean different things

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
    if (!rootMoves.length) return { move: null, score: giveaway ? MATE : -MATE, depth: 0 };
    if (rootMoves.length === 1) return { move: rootMoves[0], score: 0, depth: 0, forced: true };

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
      for (let i = 0; i < rootMoves.length; i++) {
        const m = rootMoves[i];
        make(m);
        let s;
        if (i === 0) s = -search(depth - 1, -beta, -alpha, 1);
        else {
          s = -search(depth - 1, -alpha - 1, -alpha, 1);
          if (!stopped && s > alpha) s = -search(depth - 1, -beta, -alpha, 1);
        }
        unmake(m);
        if (stopped) break;
        if (s > iterScore) { iterScore = s; iterBest = m; }
        if (s > alpha) alpha = s;
      }
      if (iterBest) {
        // a partially searched iteration is still usable: its first move was the previous best
        bestMove = iterBest; bestScore = iterScore;
      }
      if (stopped) break;
      done = depth;
      if (Math.abs(bestScore) > MATE - 500) break; // forced win/loss found
      // don't start an iteration we likely can't finish
      if (Date.now() - startT > timeMs * 0.55) break;
    }
    return { move: bestMove, score: bestScore, depth: done, nodes };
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
