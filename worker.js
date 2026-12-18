importScripts('engine.js?v=5');

const pack = (m) => m && { from: m.from, to: m.to, path: m.path, caps: m.caps, promote: m.promote };

self.onmessage = (e) => {
  const { id, board, side, opts } = e.data;
  const r = Engine.think(Int8Array.from(board), side, opts);
  self.postMessage({
    id,
    move: pack(r.move),
    score: r.score,
    depth: r.depth,
    scores: r.scores && r.scores.map((x) => ({ path: x.m.path, caps: x.m.caps, s: x.s })),
  });
};
