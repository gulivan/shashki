(function () {
  'use strict';
  const E = Engine;

  const LEVELS = [
    { name: 'Новичок', opts: { maxDepth: 2, noise: 90 } },
    { name: 'Любитель', opts: { maxDepth: 4, noise: 30 } },
    { name: 'Разрядник', opts: { timeMs: 500, maxDepth: 8 } },
    { name: 'Мастер', opts: { timeMs: 2000 } },
    { name: 'Гроссмейстер', opts: { timeMs: 6000 } },
  ];
  const STORE = 'shashki-v1';

  const $ = (id) => document.getElementById(id);
  const boardEl = $('board');
  const statusEl = $('status');

  // ---------- game state ----------
  let game; // { positions: [{b, s, irr}], moves: [move], human, level }
  let flipped = false;
  let sel = null; // { from, prefix: [squares], moves: [...] }
  let busy = false; // animating or AI thinking
  let hint = null;
  let reqId = 0;
  let pieceEls = new Map();
  let thinking = false; // the computer is searching for its move (undo may interrupt it)
  // post-game review: idx is the position on the board, cand a candidate move to show
  const review = { on: false, idx: 0, cand: -1, running: false, token: 0 };

  const cur = () => game.positions[game.positions.length - 1];
  const shown = () => (review.on ? game.positions[review.idx] : cur());

  // variant: 'classic' or 'giveaway' (поддавки: whoever cannot move wins)
  function newGame(human, level, variant = 'classic') {
    // analysis[i]: engine verdict for positions[i], filled by the review
    game = { positions: [{ b: E.initialBoard(), s: 1, irr: true }], moves: [], human, level, variant, analysis: [] };
    flipped = human < 0;
  }

  function pushMove(m) {
    const p = cur();
    const piece = p.b[m.from];
    const b = Int8Array.from(p.b);
    E.applyMove(b, m);
    game.moves.push({ path: m.path, caps: m.caps, from: m.from, to: m.to, promote: m.promote });
    game.positions.push({ b, s: -p.s, irr: m.caps.length > 0 || Math.abs(piece) === 1 });
  }

  function result() {
    return resultAt(game.positions.length - 1);
  }

  // game result at positions[at], or null while the game goes on
  function resultAt(at) {
    const p = game.positions[at];
    if (!E.genMoves(p.b, p.s).length) return { winner: game.variant === 'giveaway' ? p.s : -p.s };
    // draw rules: threefold repetition; 15 moves each with kings only and no captures
    const n = at + 1;
    let base = n - 1;
    while (base > 0 && !game.positions[base].irr) base--;
    if (n - 1 - base >= 30) return { draw: '15 ходов дамками без взятий' };
    const [h1, h2] = E.hashOf(p.b, p.s);
    let reps = 1;
    for (let i = n - 3; i >= base; i -= 2) {
      const q = game.positions[i];
      const [a, c] = E.hashOf(q.b, q.s);
      if (a === h1 && c === h2) reps++;
    }
    if (reps >= 3) return { draw: 'позиция повторилась три раза' };
    return null;
  }

  function engineOpts(extra, at = game.positions.length - 1) {
    const hs = game.positions.slice(0, at).map((q) => [...E.hashOf(q.b, q.s), q.irr ? 1 : 0]);
    return { ...extra, variant: game.variant, history: hs, lastIrreversible: game.positions[at].irr };
  }

  // ---------- persistence ----------
  function save() {
    try {
      localStorage.setItem(STORE, JSON.stringify({
        human: game.human, level: game.level, variant: game.variant, flipped, moves: game.moves.map((m) => m.path),
      }));
    } catch (_) { /* private mode */ }
  }

  function load() {
    try {
      const d = JSON.parse(localStorage.getItem(STORE) || 'null');
      if (!d) return false;
      newGame(d.human, d.level, d.variant);
      for (const path of d.moves) {
        const p = cur();
        const m = E.genMoves(p.b, p.s).find((x) => x.path.join() === path.join());
        if (!m) break;
        pushMove(m);
      }
      flipped = !!d.flipped;
      return true;
    } catch (_) {
      return false;
    }
  }

  // ---------- rendering ----------
  const view = (sq) => {
    const [r, c] = E.SQ_RC[sq];
    return flipped ? [7 - r, 7 - c] : [r, c];
  };
  const place = (el, sq) => {
    const [r, c] = view(sq);
    el.style.transform = `translate(${c * 100}%, ${r * 100}%)`;
  };

  function buildBoard() {
    boardEl.innerHTML = '';
    for (let vr = 0; vr < 8; vr++)
      for (let vc = 0; vc < 8; vc++) {
        const r = flipped ? 7 - vr : vr, c = flipped ? 7 - vc : vc;
        const d = document.createElement('div');
        const dark = (r + c) & 1;
        d.className = 'sq ' + (dark ? 'd' : 'l');
        if (dark) d.dataset.sq = E.RC_SQ[r * 8 + c];
        boardEl.appendChild(d);
      }
    boardEl.insertAdjacentHTML('beforeend', ARROWS_SVG);
    const wrap = boardEl.parentElement;
    wrap.querySelectorAll('.coord').forEach((x) => x.remove());
    for (let i = 0; i < 8; i++) {
      const file = 'abcdefgh'[flipped ? 7 - i : i];
      const rank = flipped ? i + 1 : 8 - i;
      for (const edge of ['top', 'bottom']) {
        const f = document.createElement('div');
        f.className = 'coord';
        f.textContent = file;
        f.style.left = `calc(24px + var(--sq) * ${i})`;
        f.style[edge] = '0';
        wrap.appendChild(f);
      }
      for (const edge of ['left', 'right']) {
        const rk = document.createElement('div');
        rk.className = 'coord rank' + (edge === 'left' ? ' left' : '');
        rk.textContent = rank;
        rk.style.top = `calc(24px + var(--sq) * ${i})`;
        rk.style[edge] = '0';
        wrap.appendChild(rk);
      }
    }
  }

  function sqEl(sq) {
    return boardEl.querySelector(`.sq[data-sq="${sq}"]`);
  }

  function renderPieces() {
    boardEl.querySelectorAll('.piece').forEach((x) => x.remove());
    pieceEls = new Map();
    const b = shown().b;
    for (let sq = 0; sq < 32; sq++) {
      const p = b[sq];
      if (!p) continue;
      const el = document.createElement('div');
      el.className = 'piece ' + (p > 0 ? 'w' : 'b') + (Math.abs(p) === 2 ? ' k' : '');
      el.innerHTML = '<div class="disc"></div>';
      place(el, sq);
      boardEl.appendChild(el);
      pieceEls.set(sq, el);
    }
  }

  function renderMarks() {
    boardEl.querySelectorAll('.sq').forEach((x) => x.classList.remove('last', 'target', 'cap', 'hintto'));
    pieceEls.forEach((el) => el.classList.remove('sel', 'can', 'hint'));
    const last = game.moves[(review.on ? review.idx : game.moves.length) - 1];
    if (last) for (const sq of [last.from, last.to]) sqEl(sq).classList.add('last');
    drawArrows();
    if (review.on) return;

    const res = result();
    if (busy || res || cur().s !== game.human) return;
    const moves = E.genMoves(cur().b, cur().s);
    const mustCapture = moves.length && moves[0].caps.length > 0;
    pieceEls.forEach((el, sq) => place(el, sq));
    if (mustCapture && !sel) for (const m of moves) pieceEls.get(m.from)?.classList.add('can');
    if (sel) {
      const el = pieceEls.get(sel.from);
      el?.classList.add('sel');
      if (el) place(el, sel.prefix[sel.prefix.length - 1]);
      for (const t of targets()) {
        const e = sqEl(t);
        e.classList.add('target');
        if (mustCapture) e.classList.add('cap');
      }
    }
    if (hint && !sel) {
      pieceEls.get(hint.from)?.classList.add('hint');
      sqEl(hint.to).classList.add('hintto');
    }
  }

  function renderStatus() {
    const res = result();
    statusEl.className = 'status';
    let text;
    if (res) {
      statusEl.classList.add('over');
      if (res.draw) text = 'Ничья — ' + res.draw;
      else text = res.winner === game.human ? 'Вы победили! 🎉' : 'Компьютер победил';
    } else if (cur().s === game.human && !busy) {
      const ms = E.genMoves(cur().b, cur().s);
      text = ms[0].caps.length ? 'Ваш ход — нужно бить' : 'Ваш ход';
    } else {
      text = 'Компьютер думает';
      statusEl.classList.add('think');
    }
    statusEl.textContent = text;

    const b = cur().b;
    let w = 0, bl = 0;
    for (const p of b) { if (p > 0) w++; else if (p < 0) bl++; }
    document.querySelector('h1').textContent = game.variant === 'giveaway' ? 'Поддавки' : 'Шашки';
    $('info').textContent = `${LEVELS[game.level].name} · вы играете ${game.human > 0 ? 'белыми' : 'чёрными'} · белых ${w}, чёрных ${bl}`;

    // undo may interrupt the computer's thinking, not an animation
    $('btnUndo').disabled = (busy && !thinking) || !game.moves.some((_, i) => game.positions[i].s === game.human);
    const hb = $('btnHint');
    hb.textContent = res ? 'Разбор партии' : 'Подсказка';
    hb.classList.toggle('accent', !!res);
    hb.disabled = res ? busy || !game.moves.length : busy || cur().s !== game.human;
  }

  const moveText = (m) => m.path.map(E.sqName).join(m.caps.length ? ':' : '-');

  function renderMoves(follow = true) {
    const ol = $('moves');
    ol.innerHTML = '';
    for (let i = 0; i < game.moves.length; i += 2) {
      const li = document.createElement('li');
      li.dataset.n = i / 2 + 1;
      for (let j = i; j < Math.min(i + 2, game.moves.length); j++) {
        const s = document.createElement('span');
        s.textContent = moveText(game.moves[j]);
        s.dataset.ply = j;
        if (review.on) {
          const v = verdict(j);
          if (v && v.sym) { s.dataset.sym = v.sym; s.classList.add('v-' + v.key); }
          if (j === review.idx - 1) s.classList.add('cur');
        }
        li.appendChild(s);
      }
      ol.appendChild(li);
    }
    if (!follow) return;
    const c = review.on && ol.querySelector('.cur');
    if (c) c.scrollIntoView({ block: 'nearest' });
    else if (!review.on) ol.scrollTop = ol.scrollHeight;
    else if (review.idx === 0) ol.scrollTop = 0;
  }

  function renderAll() {
    goTo.token++; // supersede any review animation on the old board
    document.querySelector('.app').classList.toggle('reviewing', review.on);
    renderPieces();
    renderMarks();
    if (review.on) renderReview();
    else renderStatus();
    renderMoves();
  }

  // ---------- input ----------
  function legal() {
    return E.genMoves(cur().b, cur().s);
  }

  // squares the player may tap next: next step of a capture chain, or the final square
  function targets() {
    const k = sel.prefix.length;
    const set = new Set();
    for (const m of sel.moves) {
      if (m.path.length > k) set.add(m.path[k]);
      set.add(m.to);
    }
    return set;
  }

  function onTap(sq) {
    if (review.on || busy || result() || cur().s !== game.human) return;
    const moves = legal();
    const b = cur().b;

    if (b[sq] * game.human > 0 && (!sel || sel.prefix.length === 1 || sq !== sel.from)) {
      const mine = moves.filter((m) => m.from === sq);
      if (sel && sel.from === sq && sel.prefix.length === 1) { sel = null; renderMarks(); return; }
      if (mine.length) { sel = { from: sq, prefix: [sq], moves: mine }; hint = null; }
      else { sel = null; flash(sq); }
      renderMarks();
      return;
    }
    if (!sel) return;

    const k = sel.prefix.length;
    const step = sel.moves.filter((m) => m.path[k] === sq);
    const cont = step.filter((m) => m.path.length > k + 1);
    const finals = sel.moves.filter((m) => m.to === sq);
    let chosen = null;
    if (cont.length) {
      // the capture goes on from here: wait for the next tap
      sel = { ...sel, prefix: [...sel.prefix, sq], moves: step };
      renderMarks();
      return;
    } else if (step.length) {
      chosen = step[0];
    } else if (finals.length && new Set(finals.map((m) => m.mask >>> 0)).size === 1) {
      chosen = finals[0]; // tapped the end square of the whole capture directly
    } else if (finals.length) {
      return; // several routes end here: the player picks the route step by step
    } else {
      sel = null; renderMarks();
      return;
    }
    sel = null;
    hint = null;
    play(chosen);
  }

  function flash(sq) {
    const el = pieceEls.get(sq);
    if (!el) return;
    el.animate([{ transform: el.style.transform + ' translateX(0)' }, { transform: el.style.transform + ' translateX(-4%)' },
      { transform: el.style.transform + ' translateX(4%)' }, { transform: el.style.transform }], { duration: 250 });
  }

  boardEl.addEventListener('click', (e) => {
    const t = e.target.closest('.sq');
    if (t && t.dataset.sq !== undefined) onTap(+t.dataset.sq);
  });

  // ---------- playing moves ----------
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  async function animate(m) {
    const pieces = pieceEls; // delayed captures belong to this render only
    const el = pieces.get(m.from);
    if (!el) return;
    el.classList.add('moving');
    for (let i = 1; i < m.path.length; i++) {
      place(el, m.path[i]);
      await wait(180);
      if (m.caps[i - 1] !== undefined) pieces.get(m.caps[i - 1])?.classList.add('gone');
    }
    if (m.promote) el.classList.add('k');
    await wait(120);
  }

  async function play(m) {
    busy = true;
    renderMarks();
    renderStatus();
    const id = reqId;
    await animate(m);
    if (id !== reqId) return; // new game during the move
    pushMove(m);
    busy = false;
    save();
    renderAll();
    maybeAI();
  }

  function maybeAI() {
    if (review.on || result() || cur().s === game.human) return;
    busy = true;
    thinking = true;
    renderStatus();
    const id = ++reqId;
    const started = Date.now();
    const p = cur();
    ask(p, engineOpts(LEVELS[game.level].opts)).then(async (r) => {
      if (id !== reqId) return;
      await wait(Math.max(0, 450 - (Date.now() - started)));
      if (id !== reqId) return;
      const m = E.genMoves(p.b, p.s).find((x) => x.path.join() === r.move.path.join());
      busy = false;
      thinking = false;
      play(m);
    });
  }

  // ---------- engine worker ----------
  let worker = null;
  const pending = new Map();
  let wid = 0;
  function startWorker() {
    try {
      const active = worker = new Worker('worker.js?v=5');
      active.onerror = () => {
        if (worker !== active) return;
        active.terminate();
        worker = null;
        for (const resolve of pending.values()) resolve(null);
        pending.clear();
      };
      active.onmessage = (e) => {
        const cb = pending.get(e.data.id);
        pending.delete(e.data.id);
        cb && cb(e.data);
      };
    } catch (_) { worker = null; }
  }
  async function ask(p, opts) {
    const request = reqId;
    if (worker) {
      const result = await new Promise((resolve) => {
        const id = ++wid;
        pending.set(id, resolve);
        worker.postMessage({ id, board: Array.from(p.b), side: p.s, opts });
      });
      if (result) return result;
    }
    // Workers may be unavailable or fail asynchronously while loading.
    await wait(30);
    if (request !== reqId) return null;
    const r = E.think(p.b, p.s, opts);
    return {
      move: r.move, score: r.score, depth: r.depth,
      scores: r.scores && r.scores.map(({ m, s }) => ({ path: m.path, caps: m.caps, s })),
    };
  }
  function cancelThinking() {
    reqId++;
    if (worker && pending.size) {
      // drop the busy worker so a new game starts instantly
      worker.terminate();
      pending.clear();
      startWorker();
    }
    busy = false;
    thinking = false;
    review.running = false;
    review.token++;
  }

  // ---------- post-game review ----------
  const ANALYSIS_MS = 350; // per position
  const SVGNS = 'http://www.w3.org/2000/svg';
  const ARROWS_SVG = `<svg class="arrows" viewBox="0 0 8 8" aria-hidden="true"><defs>
    <marker id="ahBest" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="3" markerHeight="3" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" fill="#5fd068"/></marker>
    <marker id="ahCand" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="3" markerHeight="3" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" fill="#6fd3ff"/></marker>
  </defs><g></g></svg>`;

  // scores are in "men" (100) for classic; giveaway evals swing wider
  const scale = () => (game.variant === 'giveaway' ? 200 : 130);
  const isMate = (s) => Math.abs(s) > E.MATE - 500;
  // chance to win for the side the score belongs to
  function winProb(s) {
    if (isMate(s)) return s > 0 ? 1 : 0;
    return 1 / (1 + Math.exp(-s / scale()));
  }
  function fmtEval(s) {
    if (isMate(s)) {
      const moves = Math.ceil((E.MATE - Math.abs(s)) / 2);
      return (s > 0 ? '+' : '−') + (moves ? '#' + moves : '#');
    }
    const v = Math.round(s / 10) / 10;
    return (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(1).replace('.', ',');
  }
  const samePath = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

  const VERDICTS = {
    forced: { key: 'forced', name: 'Единственный ход' },
    best: { key: 'best', name: 'Лучший ход' },
    good: { key: 'good', name: 'Хороший ход' },
    inacc: { key: 'inacc', name: 'Неточность', sym: '?!' },
    mist: { key: 'mist', name: 'Ошибка', sym: '?' },
    blun: { key: 'blun', name: 'Зевок', sym: '??' },
  };

  // how good was game.moves[j], judged from the analysis of the position before it
  function verdict(j) {
    const a = game.analysis[j];
    if (!a || !a.scores || !a.scores.length) return null;
    const played = a.scores.find((x) => samePath(x.path, game.moves[j].path));
    if (!played) return null;
    const best = a.scores[0];
    const drop = Math.max(0, winProb(best.s) - winProb(played.s));
    let v;
    if (a.scores.length === 1) v = VERDICTS.forced;
    else if (played === best || played.s >= best.s) v = VERDICTS.best;
    else if (drop < 0.06) v = VERDICTS.good;
    else if (drop < 0.12) v = VERDICTS.inacc;
    else if (drop < (game.variant === 'giveaway' ? 0.25 : 0.18)) v = VERDICTS.mist;
    else v = VERDICTS.blun;
    return { ...v, drop, best: v === VERDICTS.best || v === VERDICTS.forced ? null : best };
  }

  // lichess-style accuracy per side, from the drop in winning chances of each move
  function accuracy(side) {
    let sum = 0, n = 0;
    for (let j = 0; j < game.moves.length; j++) {
      if (game.positions[j].s !== side) continue;
      const v = verdict(j);
      if (!v || v.key === 'forced') continue;
      sum += Math.max(0, Math.min(100, 103.1668 * Math.exp(-0.04354 * v.drop * 100) - 3.1669));
      n++;
    }
    return n ? Math.round(sum / n) : null;
  }

  function openReview() {
    review.on = true;
    review.idx = game.positions.length - 1;
    review.cand = -1;
    sel = null; hint = null;
    renderAll();
    runAnalysis();
  }

  function closeReview() {
    if (review.running) cancelThinking();
    review.on = false;
    renderAll();
  }

  async function runAnalysis() {
    if (review.running) return;
    review.running = true;
    const token = review.token;
    const A = game.analysis;
    for (let i = 0; i < game.positions.length; i++) {
      if (A[i]) continue;
      const p = game.positions[i];
      const res = resultAt(i);
      if (res) {
        A[i] = { ev: res.draw ? 0 : res.winner * E.MATE, scores: [] };
      } else {
        const r = await ask(p, engineOpts({ timeMs: ANALYSIS_MS, multi: true }, i));
        if (token !== review.token || !review.on) return;
        A[i] = { ev: r.depth ? p.s * r.score : null, scores: r.scores || [] };
      }
      // the moves list gains marks as verdicts arrive; the board stays as it is
      if (review.on) {
        // Follow a visible selection, but let the user scroll away while we think.
        const list = $('moves');
        const selected = list.querySelector('.cur')?.getBoundingClientRect();
        const bounds = list.getBoundingClientRect();
        const follow = selected && selected.top < bounds.bottom && selected.bottom > bounds.top;
        renderReview();
        renderMoves(!!follow);
        drawArrows();
      }
    }
    review.running = false;
    if (review.on) renderReview();
  }

  function goTo(idx, animateStep = true) {
    idx = Math.max(0, Math.min(game.positions.length - 1, idx));
    if (idx === review.idx) return;
    const step = idx === review.idx + 1 && animateStep;
    const from = review.idx;
    // A second forward click can arrive before the first move settles.
    if (step && boardEl.querySelector('.moving')) renderPieces();
    review.idx = idx;
    review.cand = -1;
    const nav = ++goTo.token;
    if (step) {
      // slide the piece along its path, then settle on the new position
      boardEl.querySelectorAll('.sq').forEach((x) => x.classList.remove('last'));
      clearArrows();
      animate(game.moves[from]).then(() => { if (nav === goTo.token) renderAll(); });
      renderReview();
      renderMoves();
    } else renderAll();
  }
  goTo.token = 0;

  function clearArrows() {
    const g = boardEl.querySelector('.arrows g');
    if (g) g.innerHTML = '';
  }

  function arrow(g, path, kind) {
    const pts = path.map((sq) => { const [r, c] = view(sq); return [c + 0.5, r + 0.5]; });
    // stop short of the target centre so the head sits on the square
    const [x1, y1] = pts[pts.length - 2], [x2, y2] = pts[pts.length - 1];
    const len = Math.hypot(x2 - x1, y2 - y1);
    pts[pts.length - 1] = [x2 - ((x2 - x1) / len) * 0.25, y2 - ((y2 - y1) / len) * 0.25];
    const pl = document.createElementNS(SVGNS, 'polyline');
    pl.setAttribute('points', pts.map((p) => p.join(',')).join(' '));
    pl.setAttribute('class', 'arrow ' + kind);
    pl.setAttribute('marker-end', `url(#${kind === 'best' ? 'ahBest' : 'ahCand'})`);
    g.appendChild(pl);
  }

  function drawArrows() {
    clearArrows();
    if (!review.on) return;
    const g = boardEl.querySelector('.arrows g');
    if (!g) return;
    const a = game.analysis[review.idx];
    if (review.cand >= 0 && a && a.scores[review.cand]) { arrow(g, a.scores[review.cand].path, 'cand'); return; }
    // after a weaker move, show what was better from the position before it
    if (review.idx > 0) {
      const v = verdict(review.idx - 1);
      if (v && v.best && v.sym) arrow(g, v.best.path, 'best');
    }
  }

  function renderReview() {
    const n = game.positions.length - 1;
    const idx = review.idx;
    const done = game.analysis.filter(Boolean).length;

    // status: the move that led here and how good it was
    statusEl.className = 'status rv';
    statusEl.innerHTML = '';
    const line = document.createElement('div');
    const sub = document.createElement('div');
    sub.className = 'rv-sub';
    if (idx === 0) line.textContent = 'Начальная позиция';
    else {
      const j = idx - 1, m = game.moves[j];
      const num = Math.floor(j / 2) + 1 + (game.positions[j].s > 0 ? '. ' : '… ');
      const v = verdict(j);
      line.textContent = num + moveText(m) + (v && v.sym ? ' ' + v.sym : '');
      if (v) {
        const tag = document.createElement('span');
        tag.className = 'rv-tag v-' + v.key;
        tag.textContent = v.name;
        line.append(' ', tag);
        if (v.best && v.sym) sub.textContent = 'Лучше было ' + moveText(v.best);
      } else if (review.running) sub.textContent = 'Считаю…';
    }
    const res = resultAt(idx);
    if (res) {
      sub.textContent = (sub.textContent ? sub.textContent + ' · ' : '') +
        (res.draw ? 'Ничья' : res.winner === game.human ? 'Вы победили' : 'Компьютер победил');
    }
    statusEl.append(line, sub);

    // summary: progress, then accuracy of both sides
    const sum = $('rvSummary');
    if (done < n + 1) sum.textContent = `Анализ партии… ${Math.floor((done / (n + 1)) * 100)}%`;
    else {
      const me = accuracy(game.human), ai = accuracy(-game.human);
      const count = (side, key) => game.moves.filter((_, j) => game.positions[j].s === side && verdict(j)?.key === key).length;
      const errs = (side) => {
        const parts = [['blun', '??'], ['mist', '?'], ['inacc', '?!']]
          .map(([k, sym]) => { const c = count(side, k); return c ? c + sym : ''; }).filter(Boolean);
        return parts.length ? ' (' + parts.join(' ') + ')' : '';
      };
      sum.textContent = `Точность: вы ${me ?? '—'}%${errs(game.human)} · компьютер ${ai ?? '—'}%${errs(-game.human)}`;
    }

    renderGraph();
    renderEvalBar();
    renderCands();
    $('btnPrev').disabled = idx === 0;
    $('btnNext').disabled = idx === n;
    $('btnFrom').disabled = !!res;
  }

  function renderEvalBar() {
    const a = game.analysis[review.idx];
    const bar = $('evalbar');
    bar.classList.toggle('flip', flipped);
    const ready = a && a.ev !== null;
    bar.classList.toggle('pending', !ready);
    bar.querySelector('.fill').style.height = ready ? (winProb(a.ev) * 100).toFixed(1) + '%' : '';
    bar.title = ready ? fmtEval(a.ev) : '';
  }

  function renderCands() {
    const box = $('rvCands');
    box.innerHTML = '';
    const a = game.analysis[review.idx];
    if (!a) return;
    if (a.ev === null) { box.textContent = 'Нет оценки'; return; }
    if (!a.scores.length) { box.textContent = 'Оценка ' + fmtEval(a.ev); return; }
    const head = document.createElement('span');
    head.className = 'rv-ev';
    head.textContent = 'Оценка ' + fmtEval(a.ev);
    box.appendChild(head);
    const side = game.positions[review.idx].s;
    a.scores.slice(0, 3).forEach((x, i) => {
      const b = document.createElement('button');
      b.className = 'cand' + (i === review.cand ? ' on' : '');
      b.innerHTML = `<b></b> <small></small>`;
      b.firstChild.textContent = x.path.map(E.sqName).join(x.caps.length ? ':' : '-');
      b.lastChild.textContent = fmtEval(side * x.s);
      b.addEventListener('click', () => {
        review.cand = review.cand === i ? -1 : i;
        renderCands();
        drawArrows();
      });
      box.appendChild(b);
    });
  }

  // white's winning chances across the game; tap to jump to a move
  function renderGraph() {
    const svg = $('graph');
    const n = game.positions.length - 1;
    const W = Math.max(1, n);
    svg.setAttribute('viewBox', `0 0 ${W} 100`);
    const A = game.analysis;
    let d = '';
    for (let i = 0; i <= n && A[i]; i++) {
      if (A[i].ev === null) continue;
      if (!i || A[i - 1].ev === null) d += `M${i} 100`;
      d += ` L${i} ${(100 - winProb(A[i].ev) * 100).toFixed(1)}`;
      if (!A[i + 1] || A[i + 1].ev === null) d += ` L${i} 100 Z`;
    }
    let marks = '';
    for (let j = 0; j < game.moves.length; j++) {
      const v = verdict(j);
      if (v && (v.key === 'mist' || v.key === 'blun'))
        marks += `<line class="mk v-${v.key}" x1="${j + 1}" x2="${j + 1}" y1="0" y2="100"/>`;
    }
    svg.innerHTML = `<line class="mid" x1="0" x2="${W}" y1="50" y2="50"/>` +
      (A[0] ? `<path class="area" d="${d}"/>` : '') + marks +
      `<line class="now" x1="${review.idx}" x2="${review.idx}" y1="0" y2="100"/>`;
  }

  $('graph').addEventListener('click', (e) => {
    const r = $('graph').getBoundingClientRect();
    const n = game.positions.length - 1;
    goTo(Math.round(((e.clientX - r.left) / r.width) * n), false);
  });
  $('moves').addEventListener('click', (e) => {
    const s = e.target.closest('span[data-ply]');
    if (review.on && s) goTo(+s.dataset.ply + 1, false);
  });
  $('btnPrev').addEventListener('click', () => goTo(review.idx - 1));
  $('btnNext').addEventListener('click', () => goTo(review.idx + 1));
  $('btnExit').addEventListener('click', closeReview);
  // continue the game from the position on the board
  $('btnFrom').addEventListener('click', () => {
    if (resultAt(review.idx)) return;
    if (review.running) cancelThinking();
    const k = review.idx;
    game.positions.length = k + 1;
    game.moves.length = k;
    game.analysis.length = Math.min(game.analysis.length, k + 1);
    review.on = false;
    save();
    renderAll();
    maybeAI();
  });
  document.addEventListener('keydown', (e) => {
    if (!review.on || document.querySelector('dialog[open]')) return;
    if (e.key === 'ArrowLeft') goTo(review.idx - 1);
    else if (e.key === 'ArrowRight') goTo(review.idx + 1);
    else if (e.key === 'Home') goTo(0, false);
    else if (e.key === 'End') goTo(game.positions.length - 1, false);
  });

  // ---------- buttons ----------
  $('btnNew').addEventListener('click', () => {
    const dlg = $('newDialog');
    dlg.querySelector(`input[name=color][value="${game.human}"]`).checked = true;
    dlg.querySelector(`input[name=level][value="${game.level}"]`).checked = true;
    dlg.querySelector(`input[name=variant][value="${game.variant}"]`).checked = true;
    dlg.returnValue = '';
    dlg.showModal();
  });

  $('newDialog').addEventListener('close', () => {
    const dlg = $('newDialog');
    if (dlg.returnValue !== 'ok') return;
    const f = dlg.querySelector('form');
    cancelThinking();
    newGame(+f.color.value, +f.level.value, f.variant.value);
    review.on = false;
    sel = null; hint = null;
    buildBoard();
    save();
    renderAll();
    maybeAI();
  });

  $('btnUndo').addEventListener('click', () => {
    if (busy && !thinking) return;
    cancelThinking();
    // take back to the player's previous turn
    do {
      game.moves.pop();
      game.positions.pop();
    } while (game.positions.length > 1 && cur().s !== game.human);
    game.analysis.length = Math.min(game.analysis.length, game.positions.length);
    sel = null; hint = null;
    save();
    renderAll();
    maybeAI();
  });

  $('btnHint').addEventListener('click', () => {
    if (!busy && result()) { openReview(); return; }
    if (busy || result() || cur().s !== game.human) return;
    busy = true;
    sel = null;
    renderMarks();
    statusEl.textContent = 'Ищу лучший ход';
    statusEl.className = 'status think';
    $('btnHint').disabled = $('btnUndo').disabled = true;
    const id = ++reqId;
    ask(cur(), engineOpts({ timeMs: 1500 })).then((r) => {
      if (id !== reqId) return;
      busy = false;
      hint = r.move;
      renderMarks();
      renderStatus();
    });
  });

  $('btnFlip').addEventListener('click', () => {
    flipped = !flipped;
    save();
    buildBoard();
    renderAll();
  });

  // ---------- start ----------
  startWorker();
  if (!load()) newGame(1, 3);
  buildBoard();
  renderAll();
  maybeAI();
})();
