// Runs bot moves, hints and game review off the main thread so the board never freezes.
importScripts('engine.js?v=1');
const B = self.Blocade;
self.onmessage = (e) => {
  const { id, type } = e.data;
  let result = null;
  try {
    if (type === 'choose') result = B.chooseMove(e.data.state, e.data.profile, e.data.history);
    else if (type === 'hint') result = B.hint(e.data.state, e.data.history);
    else if (type === 'review') result = B.review(e.data.moves);
  } catch (err) { result = null; }
  self.postMessage({ id, result });
};
