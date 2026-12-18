importScripts('engine.js?v=3');

self.onmessage = (e) => {
  const { id, board, side, opts } = e.data;
  const r = Engine.think(Int8Array.from(board), side, opts);
  const m = r.move;
  self.postMessage({
    id,
    move: m && { from: m.from, to: m.to, path: m.path, caps: m.caps, promote: m.promote },
    score: r.score,
    depth: r.depth,
  });
};
