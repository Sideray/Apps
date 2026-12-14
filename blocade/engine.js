// Blocade rules engine + AI. Port of the Swift BlocadeCore package.
// Used by the page (rules) and by worker.js (bot search, hints, review).
(function (root) {
  'use strict';
  const DX = [0, 1, 0, -1], DY = [1, 0, -1, 0];
  const WIN = 10000;
  const GREEN = 0, RED = 1;

  // ---------- State ----------
  // Squares are indices y*9+x (x = file a..i, y = rank 1..9 from green's side).
  function newState() {
    return { p0: 4, p1: 76, h: new Uint8Array(64), v: new Uint8Array(64), w0: 10, w1: 10, turn: GREEN, ply: 0 };
  }
  const pawn = (s, p) => (p === GREEN ? s.p0 : s.p1);
  const wallsLeft = (s, p) => (p === GREEN ? s.w0 : s.w1);
  const goalRank = (p) => (p === GREEN ? 8 : 0);
  function winner(s) {
    if (((s.p0 / 9) | 0) === 8) return GREEN;
    if (((s.p1 / 9) | 0) === 0) return RED;
    return -1;
  }
  const hasH = (s, x, y) => x >= 0 && x < 8 && y >= 0 && y < 8 && s.h[y * 8 + x] === 1;
  const hasV = (s, x, y) => x >= 0 && x < 8 && y >= 0 && y < 8 && s.v[y * 8 + x] === 1;
  function hasWall(s, w) { return (w.o === 'h' ? s.h : s.v)[w.y * 8 + w.x] === 1; }

  // Directions: 0 up (+rank), 1 right (+file), 2 down, 3 left.
  function blocked(s, x, y, d) {
    switch (d) {
      case 0: return y === 8 || hasH(s, x, y) || hasH(s, x - 1, y);
      case 1: return x === 8 || hasV(s, x, y) || hasV(s, x, y - 1);
      case 2: return y === 0 || hasH(s, x, y - 1) || hasH(s, x - 1, y - 1);
      default: return x === 0 || hasV(s, x - 1, y) || hasV(s, x - 1, y - 1);
    }
  }

  function legalSteps(s, p) {
    const me = pawn(s, p), op = pawn(s, 1 - p);
    const mx = me % 9, my = (me / 9) | 0, ox = op % 9, oy = (op / 9) | 0;
    const out = [];
    for (let d = 0; d < 4; d++) {
      if (blocked(s, mx, my, d)) continue;
      const nx = mx + DX[d], ny = my + DY[d];
      if (nx !== ox || ny !== oy) { out.push(ny * 9 + nx); continue; }
      if (!blocked(s, nx, ny, d)) out.push((ny + DY[d]) * 9 + nx + DX[d]);
      else for (const sd of [(d + 1) % 4, (d + 3) % 4])
        if (!blocked(s, nx, ny, sd)) out.push((ny + DY[sd]) * 9 + nx + DX[sd]);
    }
    return out;
  }

  function isWallPlaceable(s, w) {
    const { x, y } = w;
    if (x < 0 || x >= 8 || y < 0 || y >= 8) return false;
    if (w.o === 'h') return !hasH(s, x, y) && !hasV(s, x, y) && !hasH(s, x - 1, y) && !hasH(s, x + 1, y);
    return !hasV(s, x, y) && !hasH(s, x, y) && !hasV(s, x, y - 1) && !hasV(s, x, y + 1);
  }

  function withWall(s, w) {
    const n = { p0: s.p0, p1: s.p1, h: s.h, v: s.v, w0: s.w0, w1: s.w1, turn: s.turn, ply: s.ply };
    if (w.o === 'h') { n.h = s.h.slice(); n.h[w.y * 8 + w.x] = 1; }
    else { n.v = s.v.slice(); n.v[w.y * 8 + w.x] = 1; }
    return n;
  }

  // ---------- Paths ----------
  const distBuf = new Uint8Array(81), queueBuf = new Uint8Array(81);
  /** Shortest steps to the goal row ignoring pawns, or -1 if cut off. */
  function distance(s, p) {
    const start = pawn(s, p), goal = goalRank(p);
    if (((start / 9) | 0) === goal) return 0;
    distBuf.fill(0);
    let head = 0, tail = 0;
    distBuf[start] = 1; queueBuf[tail++] = start;
    while (head < tail) {
      const cur = queueBuf[head++], cx = cur % 9, cy = (cur / 9) | 0, cd = distBuf[cur];
      for (let d = 0; d < 4; d++) {
        if (blocked(s, cx, cy, d)) continue;
        const nx = cx + DX[d], ny = cy + DY[d], ni = ny * 9 + nx;
        if (distBuf[ni] !== 0) continue;
        distBuf[ni] = cd + 1;
        if (ny === goal) return cd;
        queueBuf[tail++] = ni;
      }
    }
    return -1;
  }

  function shortestPath(s, p) {
    const start = pawn(s, p), goal = goalRank(p);
    const parent = new Int16Array(81).fill(-2);
    const queue = [start];
    parent[start] = -1;
    let head = 0, found = ((start / 9) | 0) === goal ? start : -1;
    while (found < 0 && head < queue.length) {
      const cur = queue[head++], cx = cur % 9, cy = (cur / 9) | 0;
      for (let d = 0; d < 4; d++) {
        if (blocked(s, cx, cy, d)) continue;
        const ni = (cy + DY[d]) * 9 + cx + DX[d];
        if (parent[ni] !== -2) continue;
        parent[ni] = cur;
        if (((ni / 9) | 0) === goal) { found = ni; break; }
        queue.push(ni);
      }
    }
    if (found < 0) return null;
    const path = [];
    for (let c = found; c !== -1; c = parent[c]) path.push(c);
    return path.reverse();
  }

  function wallsCutting(path) {
    const seen = new Set(), out = [];
    const add = (x, y, o) => {
      if (x < 0 || x >= 8 || y < 0 || y >= 8) return;
      const k = o + (y * 8 + x);
      if (!seen.has(k)) { seen.add(k); out.push({ x, y, o }); }
    };
    for (let i = 0; i < path.length - 1; i++) {
      const ax = path[i] % 9, ay = (path[i] / 9) | 0, bx = path[i + 1] % 9, by = (path[i + 1] / 9) | 0;
      if (ax === bx) { const lo = Math.min(ay, by); add(ax - 1, lo, 'h'); add(ax, lo, 'h'); }
      else { const lo = Math.min(ax, bx); add(lo, ay - 1, 'v'); add(lo, ay, 'v'); }
    }
    return out;
  }

  // ---------- Moves ----------
  // Move: {k:'s', i:squareIndex} or {k:'w', x, y, o:'h'|'v'}
  function isLegalWall(s, w) {
    if (wallsLeft(s, s.turn) <= 0 || !isWallPlaceable(s, w)) return false;
    const n = withWall(s, w);
    return distance(n, GREEN) >= 0 && distance(n, RED) >= 0;
  }
  function isLegal(s, m) {
    if (winner(s) >= 0) return false;
    if (m.k === 's') return legalSteps(s, s.turn).includes(m.i);
    return isLegalWall(s, m);
  }
  function applying(s, m) {
    let n;
    if (m.k === 's') {
      n = { p0: s.p0, p1: s.p1, h: s.h, v: s.v, w0: s.w0, w1: s.w1, turn: s.turn, ply: s.ply };
      if (s.turn === GREEN) n.p0 = m.i; else n.p1 = m.i;
    } else {
      n = withWall(s, m);
      if (s.turn === GREEN) n.w0--; else n.w1--;
    }
    n.turn = 1 - s.turn; n.ply = s.ply + 1;
    return n;
  }
  const ALL_WALLS = [];
  for (const o of ['h', 'v']) for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) ALL_WALLS.push({ x, y, o });
  function legalMoves(s) {
    if (winner(s) >= 0) return [];
    const out = legalSteps(s, s.turn).map((i) => ({ k: 's', i }));
    if (wallsLeft(s, s.turn) > 0) for (const w of ALL_WALLS) if (isLegalWall(s, w)) out.push({ k: 'w', x: w.x, y: w.y, o: w.o });
    return out;
  }
  const moveEq = (a, b) => a && b && a.k === b.k && (a.k === 's' ? a.i === b.i : a.x === b.x && a.y === b.y && a.o === b.o);
  const sqName = (i) => String.fromCharCode(97 + (i % 9)) + (((i / 9) | 0) + 1);
  const notation = (m) => (m.k === 's' ? sqName(m.i) : sqName(m.y * 9 + m.x) + m.o);
  function parseMove(str) {
    const f = str.charCodeAt(0) - 97, r = parseInt(str[1], 10) - 1;
    if (str.length === 3) return { k: 'w', x: f, y: r, o: str[2] };
    return { k: 's', i: r * 9 + f };
  }
  function stateKey(s) {
    let k = s.p0 + ',' + s.p1 + ',' + s.w0 + ',' + s.w1 + ',' + s.turn + ':';
    for (let i = 0; i < 64; i++) if (s.h[i]) k += 'h' + i;
    for (let i = 0; i < 64; i++) if (s.v[i]) k += 'v' + i;
    return k;
  }

  // ---------- Search ----------
  const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

  function Searcher(timeBudget, wallWeight) {
    this.deadline = now() + timeBudget * 1000;
    this.wallWeight = wallWeight;
    this.avoid = new Set();
    this.recentOwn = new Set();
    this.nodes = 0;
    this.aborted = false;
  }
  Searcher.prototype.evaluate = function (s) {
    const me = s.turn, dm = distance(s, me), dop = distance(s, 1 - me);
    if (dm < 0 || dop < 0) return 0;
    return (dop - dm) + 0.4 + this.wallWeight * (wallsLeft(s, me) - wallsLeft(s, 1 - me));
  };
  Searcher.prototype.candidates = function (s, maxWalls) {
    const me = s.turn, opp = 1 - me, scored = [];
    for (const i of legalSteps(s, me)) {
      const m = { k: 's', i };
      const d = distance(applying(s, m), me);
      scored.push([m, 100 - (d < 0 ? 99 : d)]);
    }
    if (wallsLeft(s, me) > 0) {
      const dOpp = distance(s, opp), dMe = distance(s, me), path = shortestPath(s, opp);
      if (dOpp >= 0 && dMe >= 0 && path) {
        const walls = [];
        for (const w of wallsCutting(path)) {
          if (!isWallPlaceable(s, w)) continue;
          const c = withWall(s, w), dO = distance(c, opp), dM = distance(c, me);
          if (dO < 0 || dM < 0 || dO <= dOpp) continue;
          walls.push([{ k: 'w', x: w.x, y: w.y, o: w.o }, (dO - dOpp) - (dM - dMe) * 1.1]);
        }
        walls.sort((a, b) => b[1] - a[1]);
        for (const w of walls.slice(0, maxWalls)) scored.push(w);
      }
    }
    scored.sort((a, b) => b[1] - a[1]);
    return scored.map((x) => x[0]);
  };
  Searcher.prototype.negamax = function (s, depth, alpha, beta) {
    this.nodes++;
    if ((this.nodes & 255) === 0 && now() >= this.deadline) this.aborted = true;
    if (this.aborted) return 0;
    if (winner(s) >= 0) return -WIN + s.ply;
    const me = s.turn;
    if (s.w0 === 0 && s.w1 === 0) {
      const g = s.p0, r = s.p1;
      if (Math.abs(g % 9 - r % 9) + Math.abs(((g / 9) | 0) - ((r / 9) | 0)) > 3) {
        const dm = distance(s, me), dop = distance(s, 1 - me);
        if (dm >= 0 && dop >= 0) return dm <= dop ? 5000 - dm : -5000 + dop;
      }
    }
    if (depth === 0) return this.evaluate(s);
    let best = -Infinity;
    for (const m of this.candidates(s, depth >= 3 ? 6 : 8)) {
      const v = -this.negamax(applying(s, m), depth - 1, -beta, -alpha);
      if (this.aborted) return 0;
      if (v > best) best = v;
      if (best > alpha) alpha = best;
      if (alpha >= beta) break;
    }
    return isFinite(best) ? best : this.evaluate(s);
  };
  Searcher.prototype.search = function (s, maxDepth, rootScores) {
    let rootMoves = this.candidates(s, 10);
    if (!rootMoves.length) return null;
    let result = { best: rootMoves[0], score: 0, depth: 0, rootScores: [] };
    const before = distance(s, s.turn);
    for (let depth = 1; depth <= Math.max(1, maxDepth); depth++) {
      let alpha = -Infinity, bestMove = rootMoves[0], bestScore = -Infinity;
      const scores = [];
      for (const m of rootMoves) {
        const child = applying(s, m);
        let v;
        if (winner(child) >= 0) v = WIN - child.ply;
        else v = -this.negamax(child, depth - 1, -Infinity, rootScores ? Infinity : -alpha);
        if (this.aborted) break;
        if (this.avoid.has(stateKey(child))) v -= 2.0;
        if (m.k === 's' && this.recentOwn.has(m.i)) {
          const after = distance(child, s.turn);
          if (before >= 0 && after >= 0 && after >= before) v -= 1.5;
        }
        scores.push({ move: m, score: v });
        if (v > bestScore) { bestScore = v; bestMove = m; }
        if (!rootScores && bestScore > alpha) alpha = bestScore;
      }
      if (this.aborted && depth > 1) break;
      if (scores.length) result = { best: bestMove, score: bestScore, depth, rootScores: scores };
      if (this.aborted) break;
      if (bestScore > WIN - 100) break;
      rootMoves = rootMoves.filter((m) => !moveEq(m, bestMove));
      rootMoves.unshift(bestMove);
      if (now() >= this.deadline) break;
    }
    return result;
  };

  // ---------- Bots ----------
  const TIERS = [
    { title: 'Beginner', blurb: 'Learning the grooves', t: [1, 0.2, 2.2, 0.28, false] },
    { title: 'Intermediate', blurb: 'Solid fundamentals', t: [2, 0.4, 1.1, 0.12, false] },
    { title: 'Advanced', blurb: 'Plans ahead', t: [2, 0.6, 0.5, 0.05, false] },
    { title: 'Nightshift', blurb: 'Sharp after dark', t: [3, 0.9, 0, 0, true] },
    { title: 'Lockdown', blurb: 'Walls everywhere', t: [5, 1.5, 0, 0, true] },
    { title: 'Genius', blurb: 'No mercy', t: [6, 1.6, 0, 0, true] },
  ];
  const RAW = [
    [0, 'Pip', 640, 'Which way is up again?', 0.2, 0.5], [0, 'Tumble', 720, 'Walls are for bumping into.', 0.5, 0.8],
    [0, 'Mossy', 810, 'Slow and steady. Mostly slow.', 0.3, 1.1], [0, 'Dot', 900, 'One square at a time!', 0.1, 0.6],
    [1, 'Riko-9', 1140, 'I never take the long way.', 0.15, 0.5], [1, 'Marlow', 1190, "Let's see what you've got.", 0.5, 0.8],
    [1, 'Juno', 1240, 'A wall here, a wall there.', 0.7, 0.7], [1, 'Cobble', 1290, 'Patience wins races.', 0.4, 1.0],
    [2, 'Sable', 1400, 'I can see three moves ahead.', 0.4, 0.7], [2, 'Quill', 1450, 'Every groove has a purpose.', 0.6, 0.9],
    [2, 'Brisk', 1510, 'Fast feet, faster mind.', 0.2, 0.5], [2, 'Oriel', 1570, 'Shall we dance?', 0.5, 0.8],
    [3, 'Vesper', 1700, 'The lights are low. Good.', 0.5, 0.8], [3, 'Hollow', 1760, "You're already behind.", 0.7, 1.0],
    [3, 'Dusk', 1820, 'Quiet moves win loud games.', 0.3, 0.7], [3, 'Wick', 1880, 'Burning the candle at both ends.', 0.5, 0.9],
    [4, 'Bastion', 2000, 'Nothing gets through.', 0.9, 1.0], [4, 'Gatekeeper', 2060, 'Wall. Wall. Wall.', 0.95, 0.9],
    [4, 'Sentry', 2120, "I've already blocked that.", 0.8, 1.1], [4, 'Citadel', 2180, 'Try the other door. Oh wait.', 0.85, 1.2],
    [5, 'Ada-X', 2350, "I've seen this position before.", 0.5, 1.0], [5, 'Euler', 2420, 'The shortest path is a proof.', 0.4, 1.2],
    [5, 'Nova', 2500, 'Resistance is geometrical.', 0.6, 1.1], [5, 'Zenith', 2600, 'There is no better move.', 0.5, 1.3],
  ];
  const BOTS = RAW.map(([tier, name, rating, quote, appetite, think]) => {
    const t = TIERS[tier].t;
    return { id: name.toLowerCase().replace(/ /g, '-'), name, tier, rating, quote, depth: t[0], timeBudget: t[1],
      noise: t[2], blunderRate: t[3], openingBook: t[4], wallAppetite: appetite, minThink: think };
  });
  const botById = (id) => BOTS.find((b) => b.id === id) || null;

  function recentSquares(history, p) {
    return new Set(history.slice(-12).map((s) => pawn(s, p)));
  }
  function chooseMove(state, profile, history) {
    if (winner(state) >= 0) return null;
    if (profile.openingBook && state.ply < 2) {
      const me = pawn(state, state.turn);
      const fwd = me + (state.turn === GREEN ? 9 : -9);
      const m = { k: 's', i: fwd };
      if (fwd >= 0 && fwd < 81 && isLegal(state, m)) return m;
    }
    const noisy = profile.noise > 0 || profile.blunderRate > 0;
    const sr = new Searcher(profile.timeBudget, 1.4 - 0.8 * profile.wallAppetite);
    sr.avoid = new Set(history.map(stateKey));
    sr.recentOwn = recentSquares(history, state.turn);
    const r = sr.search(state, profile.depth, noisy);
    if (!r) return legalMoves(state)[0] || null;
    if (!noisy || !r.rootScores.length) return r.best;
    const scored = r.rootScores.map(({ move, score }) => {
      let v = score + (Math.random() * 2 - 1) * profile.noise;
      if (move.k === 'w') v += (profile.wallAppetite - 0.5) * 1.2;
      return [move, v];
    });
    scored.sort((a, b) => b[1] - a[1]);
    if (r.score < WIN - 100 && Math.random() < profile.blunderRate && scored.length > 1) {
      const hi = Math.min(5, scored.length);
      return scored[1 + Math.floor(Math.random() * (hi - 1))][0];
    }
    return scored[0][0];
  }
  function hint(state, history) {
    if (winner(state) >= 0) return null;
    const sr = new Searcher(0.9, 0.9);
    sr.avoid = new Set(history.map(stateKey));
    sr.recentOwn = recentSquares(history, state.turn);
    const r = sr.search(state, 6, false);
    return r ? r.best : null;
  }
  const GRADES = ['Best', 'Good', 'Inaccuracy', 'Mistake', 'Blunder'];
  function review(moves) {
    let s = newState();
    const grades = [];
    for (const m of moves) {
      if (!isLegal(s, m)) break;
      const sr = new Searcher(0.5, 0.25), child = applying(s, m);
      let loss = 0;
      const r = sr.search(s, 3, true);
      if (r && r.rootScores.length) {
        const best = Math.max(...r.rootScores.map((x) => x.score));
        let played;
        const hit = r.rootScores.find((x) => moveEq(x.move, m));
        if (hit) played = hit.score;
        else if (winner(child) >= 0) played = WIN;
        else played = -new Searcher(0.3, 0.25).negamax(child, 2, -Infinity, Infinity);
        loss = Math.max(0, best - played);
      }
      grades.push(loss <= 0.3 ? 0 : loss <= 1 ? 1 : loss <= 2 ? 2 : loss <= 4 ? 3 : 4);
      s = child;
    }
    return grades;
  }

  root.Blocade = {
    GREEN, RED, newState, pawn, wallsLeft, goalRank, winner, hasWall, legalSteps, isWallPlaceable, isLegalWall,
    isLegal, applying, legalMoves, distance, shortestPath, moveEq, notation, parseMove, sqName, stateKey,
    TIERS, BOTS, botById, chooseMove, hint, review, GRADES, ALL_WALLS,
  };
})(typeof self !== 'undefined' ? self : globalThis);
