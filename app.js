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

  const cur = () => game.positions[game.positions.length - 1];

  // variant: 'classic' or 'giveaway' (поддавки: whoever cannot move wins)
  function newGame(human, level, variant = 'classic') {
    game = { positions: [{ b: E.initialBoard(), s: 1, irr: true }], moves: [], human, level, variant };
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
    const p = cur();
    if (!E.genMoves(p.b, p.s).length) return { winner: game.variant === 'giveaway' ? p.s : -p.s };
    // draw rules: threefold repetition; 15 moves each with kings only and no captures
    const n = game.positions.length;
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

  function engineOpts(extra) {
    const hs = game.positions.slice(0, -1).map((q) => [...E.hashOf(q.b, q.s), q.irr ? 1 : 0]);
    return { ...extra, variant: game.variant, history: hs, lastIrreversible: cur().irr };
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
        rk.className = 'coord rank';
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
    const b = cur().b;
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
    const last = game.moves[game.moves.length - 1];
    if (last) for (const sq of [last.from, last.to]) sqEl(sq).classList.add('last');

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

    $('btnUndo').disabled = busy || !game.moves.some((_, i) => game.positions[i].s === game.human);
    $('btnHint').disabled = busy || !!res || cur().s !== game.human;
  }

  function renderMoves() {
    const ol = $('moves');
    ol.innerHTML = '';
    for (let i = 0; i < game.moves.length; i += 2) {
      const li = document.createElement('li');
      li.dataset.n = i / 2 + 1;
      for (const m of game.moves.slice(i, i + 2)) {
        const s = document.createElement('span');
        s.textContent = m.path.map(E.sqName).join(m.caps.length ? ':' : '-');
        li.appendChild(s);
      }
      ol.appendChild(li);
    }
    ol.scrollTop = ol.scrollHeight;
  }

  function renderAll() {
    renderPieces();
    renderMarks();
    renderStatus();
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
    if (busy || result() || cur().s !== game.human) return;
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
    const el = pieceEls.get(m.from);
    if (!el) return;
    el.classList.add('moving');
    for (let i = 1; i < m.path.length; i++) {
      place(el, m.path[i]);
      await wait(180);
      if (m.caps[i - 1] !== undefined) pieceEls.get(m.caps[i - 1])?.classList.add('gone');
    }
    if (m.promote) el.classList.add('k');
    await wait(120);
  }

  async function play(m) {
    busy = true;
    renderMarks();
    renderStatus();
    await animate(m);
    pushMove(m);
    busy = false;
    save();
    renderAll();
    maybeAI();
  }

  function maybeAI() {
    if (result() || cur().s === game.human) return;
    busy = true;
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
      play(m);
    });
  }

  // ---------- engine worker ----------
  let worker = null;
  const pending = new Map();
  let wid = 0;
  function startWorker() {
    try {
      worker = new Worker('worker.js?v=4');
      worker.onmessage = (e) => {
        const cb = pending.get(e.data.id);
        pending.delete(e.data.id);
        cb && cb(e.data);
      };
    } catch (_) { worker = null; }
  }
  function ask(p, opts) {
    if (!worker) {
      // fallback: think on the main thread
      return wait(30).then(() => {
        const r = E.think(p.b, p.s, opts);
        return { move: r.move };
      });
    }
    return new Promise((resolve) => {
      const id = ++wid;
      pending.set(id, resolve);
      worker.postMessage({ id, board: Array.from(p.b), side: p.s, opts });
    });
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
  }

  // ---------- buttons ----------
  $('btnNew').addEventListener('click', () => {
    const dlg = $('newDialog');
    dlg.querySelector(`input[name=color][value="${game.human}"]`).checked = true;
    dlg.querySelector(`input[name=level][value="${game.level}"]`).checked = true;
    dlg.querySelector(`input[name=variant][value="${game.variant}"]`).checked = true;
    dlg.showModal();
  });

  $('newDialog').addEventListener('close', () => {
    const dlg = $('newDialog');
    if (dlg.returnValue !== 'ok') return;
    const f = dlg.querySelector('form');
    cancelThinking();
    newGame(+f.color.value, +f.level.value, f.variant.value);
    sel = null; hint = null;
    buildBoard();
    save();
    renderAll();
    maybeAI();
  });

  $('btnUndo').addEventListener('click', () => {
    if (busy) return;
    cancelThinking();
    // take back to the player's previous turn
    do {
      game.moves.pop();
      game.positions.pop();
    } while (game.positions.length > 1 && cur().s !== game.human);
    sel = null; hint = null;
    save();
    renderAll();
    maybeAI();
  });

  $('btnHint').addEventListener('click', () => {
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
