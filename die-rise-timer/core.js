// The maths behind the timer. No page code here, so it can be tested on its own.
//
// Black Ops 2 seeds its random numbers from the PC's uptime in milliseconds when Die Rise loads or
// fast-restarts. Everything the page predicts comes from fixed positions ("rolls") after that seed.
// Checked against 19 logged Die Rise loads on Plutonium.
(function (root) {
  const MUL = 214013, ADD = 2531011;
  const WINDS = ["north", "south", "east", "west"]; // the order the game's script lists them in
  // First roll of each choice, counted from 1.
  const ROLL = { tower: 36, spawns: 57, character: 77, parts: 83 };
  // Map file order. The third number says which side the spawn belongs to (0 = either).
  const SPAWNS = [
    [1423, 1291, 2], [1709, 1159, 2], [1381, 1373, 2], [1667, 1373, 2], [1783, 1237, 2],
    [1783, 1153, 2], [1337, 1417, 2], [1333, 1329, 2], [1523, 1275, 1], [1519, 1545, 2],
    [1596, 1320, 2], [1391, 1529, 2], [1327, 1491, 1], [1587, 1259, 1], [1455, 1549, 2],
    [1547, 1473, 2], [1599, 1425, 2], [1331, 1551, 1], [1659, 1265, 2],
  ];
  const PARTS = 7; // door, bellows, compressor, whistle, CO2, cooker, handle
  const POWER = [null, null, null, null, 0, 0, 1]; // which spot of a Sliquifier part is on the power floor

  // The generator state just before a given roll, in one step: state = seed * mul + add.
  function skipTo(roll) {
    let mul = 1, add = 0;
    for (let i = 1; i < roll; i++) {
      add = (Math.imul(add, MUL) + ADD) >>> 0;
      mul = Math.imul(mul, MUL) >>> 0;
    }
    return { mul, add };
  }
  const JUMP = {};
  for (const key in ROLL) JUMP[key] = skipTo(ROLL[key]);
  const start = (seed, key) => (Math.imul(seed, JUMP[key].mul) + JUMP[key].add) >>> 0;
  const next = (s) => (Math.imul(s, MUL) + ADD) >>> 0;
  const pick = (s, n) => ((s >>> 17) * n) >>> 15;

  // The game's own shuffle: walk the list and swap each item with a random one.
  function shuffle(list, s) {
    for (let i = 0; i < list.length; i++) {
      s = next(s);
      const j = pick(s, list.length), t = list[i];
      list[i] = list[j];
      list[j] = t;
    }
    return s;
  }
  function towerOf(seed) {
    const order = [0, 1, 2, 3];
    shuffle(order, start(seed, "tower"));
    return order;
  }
  function partsOf(seed) {
    let s = start(seed, "parts");
    const out = [];
    for (let i = 0; i < PARTS; i++) out.push(pick((s = next(s)), 2));
    return out;
  }
  function characterOf(seed) {
    const list = [0, 1, 2, 3];
    shuffle(list, start(seed, "character"));
    return list[0];
  }
  function spawnOf(seed) {
    const list = SPAWNS.map((_, i) => i);
    const s = next(shuffle(list, start(seed, "spawns")));
    const drop = pick(s, 100) > 50 ? 2 : 1;
    return list.find((i) => SPAWNS[i][2] !== drop);
  }
  const onPower = (parts) => POWER.reduce((n, spot, i) => n + (spot !== null && parts[i] === spot ? 1 : 0), 0);

  // goal: { tower: [0-3 or null ×4], parts: [0, 1 or null ×7], maxPower: 0-3 }
  function meets(seed, goal) {
    if (goal.maxPower < 3 || goal.parts.some((x) => x !== null)) {
      const parts = partsOf(seed);
      for (let i = 0; i < PARTS; i++) if (goal.parts[i] !== null && goal.parts[i] !== parts[i]) return false;
      if (onPower(parts) > goal.maxPower) return false;
    }
    if (goal.tower.some((x) => x !== null)) {
      const order = towerOf(seed);
      for (let i = 0; i < 4; i++) if (goal.tower[i] !== null && goal.tower[i] !== order[i]) return false;
    }
    return true;
  }

  // seen: { spawn, character, parts: [7], seed } with null for anything not entered
  const partSeen = (seen) => seen.parts.some((x) => x !== null);
  function fits(seed, seen) {
    if (seen.seed != null) return seed === seen.seed;
    if (partSeen(seen)) {
      const parts = partsOf(seed);
      for (let i = 0; i < PARTS; i++) if (seen.parts[i] !== null && seen.parts[i] !== parts[i]) return false;
    }
    if (seen.character !== null && characterOf(seed) !== seen.character) return false;
    return seen.spawn === null || spawnOf(seed) === seen.spawn;
  }

  // ---- Learning the timing -------------------------------------------------------------------------
  // "Offset" = seed minus the page's clock at GO. It covers the hand sync, sound delay, restart delay and
  // your habit of pressing early or late, so none of them has to be measured on its own.
  const SPREADS = [8, 12, 18, 27, 40, 60]; // how much single presses vary, in ms
  const SPREAD_PRIOR = [0.1, 0.2, 0.25, 0.25, 0.13, 0.07];
  const DRIFT = 0.00002; // two PC clocks can drift apart by about 20 ms per 1,000 s
  const MISTAKE = 0.04; // chance that an entry is wrong or the press was way off

  function bell(sd) {
    const r = Math.ceil(sd * 3.5), w = new Float64Array(2 * r + 1);
    let sum = 0;
    for (let i = -r; i <= r; i++) sum += w[i + r] = Math.exp(-(i * i) / (2 * sd * sd));
    for (let i = 0; i < w.length; i++) w[i] /= sum;
    return w;
  }

  // A restart at any moment: the player tells the page afterwards, so `at` is only a rough time. The restart
  // may lie from EARLY ms before it to LATE ms after it.
  const EARLY = 3000, LATE = 400;
  // How likely each gap is, for reading a restart back: a quarter of them right at the tap, the rest anywhere.
  const GAP = new Float64Array(EARLY + LATE + 1);
  for (let i = 0; i < GAP.length; i++) GAP[i] = 0.75 / GAP.length + 0.25 * Math.exp(-(((i - EARLY) / 150) ** 2) / 2) / 376;

  // sync: { offset, reach }; tries: [{ at, seen, loose }], both on the page's clock.
  // Returns the chance of each offset for each spread.
  function learn(sync, tries, now) {
    const lo = Math.round(sync.offset - sync.reach), n = 2 * sync.reach + 1;
    const log = SPREADS.map((_, k) => new Float64Array(n).fill(Math.log(SPREAD_PRIOR[k])));
    const newest = tries.length ? tries[tries.length - 1].at : now;
    let matches = Infinity;
    for (const t of tries) {
      const pad = t.loose ? EARLY + LATE : 260, hit = new Uint8Array(n + 2 * pad), at = Math.round(t.at);
      let count = 0;
      for (let i = 0; i < hit.length; i++) count += hit[i] = fits((at + lo + i - pad) >>> 0, t.seen) ? 1 : 0;
      matches = count;
      const base = Math.max(count / hit.length, 1 / 4000);
      if (t.loose) {
        // Every gap counts the same here, so a habit of tapping late can't pass for exact timing.
        const p = new Float64Array(n);
        for (let i = 0; i < hit.length; i++) {
          if (!hit[i]) continue;
          const a = Math.max(0, i - pad - LATE), b = Math.min(n - 1, i - pad + EARLY);
          for (let x = a; x <= b; x++) p[x] += 1 / GAP.length;
        }
        for (const row of log) for (let i = 0; i < n; i++) row[i] += Math.log((1 - MISTAKE) * p[i] + MISTAKE * base);
        continue;
      }
      SPREADS.forEach((sd, k) => {
        const wide = Math.min(74, Math.hypot(sd, DRIFT * (newest - t.at)));
        const w = bell(wide), r = (w.length - 1) / 2;
        const p = new Float64Array(n);
        for (let i = 0; i < hit.length; i++) {
          if (!hit[i]) continue;
          for (let j = -r; j <= r; j++) {
            const x = i - pad + j;
            if (x >= 0 && x < n) p[x] += w[j + r];
          }
        }
        for (let i = 0; i < n; i++) log[k][i] += Math.log((1 - MISTAKE) * p[i] + MISTAKE * base);
      });
    }
    let top = -Infinity, sum = 0;
    for (const row of log) for (const v of row) if (v > top) top = v;
    const chance = log.map((row) => row.map((v) => Math.exp(v - top)));
    for (const row of chance) for (const v of row) sum += v;
    for (const row of chance) for (let i = 0; i < n; i++) row[i] /= sum;
    return { lo, n, chance, newest, matches };
  }

  // Where the next press at GO will land, relative to the page's clock: { lo, w }.
  function forecast(model, at) {
    const pad = 300, w = new Float64Array(model.n + 2 * pad);
    SPREADS.forEach((sd, k) => {
      const b = bell(Math.min(80, Math.hypot(sd, DRIFT * Math.max(0, at - model.newest)))), r = (b.length - 1) / 2;
      const row = model.chance[k];
      for (let i = 0; i < model.n; i++) {
        if (row[i] < 1e-7) continue;
        for (let j = -r; j <= r; j++) w[i + pad + j] += row[i] * b[j + r];
      }
    });
    return { lo: model.lo - pad, w };
  }

  // The same forecast for a restart that was only tapped in afterwards.
  function loosen(f) {
    const w = new Float64Array(f.w.length + GAP.length - 1);
    for (let i = 0; i < f.w.length; i++) {
      if (f.w[i] < 1e-8) continue;
      for (let j = 0; j < GAP.length; j++) w[i + j] += f.w[i] * GAP[j];
    }
    return { lo: f.lo - EARLY, w };
  }

  // How well the timing is known: the narrowest stretch that holds 80% of the chance, in ms.
  function width(f) {
    let best = f.w.length, a = 0, sum = 0;
    for (let b = 0; b < f.w.length; b++) {
      sum += f.w[b];
      while (sum - f.w[a] >= 0.8) sum -= f.w[a++];
      if (sum >= 0.8) best = Math.min(best, b - a + 1);
    }
    return best;
  }
  const typicalSpread = (model) =>
    model.chance.reduce((s, row, k) => s + SPREADS[k] * row.reduce((a, b) => a + b, 0), 0);

  // Where the middle of the forecast sits in its list.
  function middle(f) {
    let sum = 0, i = 0;
    while (i < f.w.length - 1 && (sum += f.w[i]) < 0.5) i++;
    return i;
  }
  // The moments to aim for: the middle of a stretch of 4 or 5 good milliseconds in a row. Longer stretches are
  // left out on purpose. For each length this gives the one with the best chance within each time limit, where
  // the chance counts every nearby millisecond too. If a goal has no such stretch, the closest length is used.
  // Limits are ms after `from`, rising. Returns { runs: [{ at, chance, length }], base }.
  const LENGTHS = [5, 4];
  function plan(f, goal, from, limits) {
    from = Math.ceil(from);
    let top = 0, kept = 0, first = -1, last = 0;
    for (const v of f.w) if (v > top) top = v;
    for (let i = 0; i < f.w.length; i++) if (f.w[i] > top * 0.002) { if (first < 0) first = i; last = i; kept += f.w[i]; }
    const span = last - first + 1, w = f.w.subarray(first, last + 1), aim = middle(f) - first;
    const total = limits[limits.length - 1], hit = new Uint8Array(total + span);
    let hits = 0;
    for (let i = 0; i < hit.length; i++) hits += hit[i] = meets((from + f.lo + first + i) >>> 0, goal) ? 1 : 0;
    const base = hits / hit.length;
    if (base === 1) return { runs: [], base };
    // Every complete stretch, by length: where its middle would be pressed.
    const found = new Map();
    for (let i = aim, len = 0; i < hit.length; i++) {
      if (hit[i]) { len++; continue; }
      const j = i - 1 - Math.floor(len / 2) - aim;
      if (len && j >= 0 && j < total && i - len > 0 && !hit[i - len - 1]) found.has(len) ? found.get(len).push(j) : found.set(len, [j]);
      len = 0;
    }
    let lengths = LENGTHS.filter((n) => found.has(n));
    if (!lengths.length) lengths = [...found.keys()].sort((a, b) => (a > 5) - (b > 5) || (a > 5 ? a - b : b - a)).slice(0, 1);
    const runs = [];
    for (const length of lengths) {
      let best = null, l = 0;
      const close = () => { if (best && runs[runs.length - 1] !== best) runs.push(best); };
      for (const j of found.get(length)) {
        while (j >= limits[l]) { close(); l++; }
        let p = (1 - kept) * base;
        for (let i = 0; i < span; i++) if (hit[j + i]) p += w[i];
        if (!best || p > best.chance) best = { at: from + j, chance: p, length };
      }
      close();
    }
    return { runs, base };
  }

  // The seeds that fit one restart, most likely first: [{ seed, chance }].
  function explain(f, at, seen) {
    const out = [];
    let sum = 0;
    at = Math.round(at);
    for (let i = 0; i < f.w.length; i++) {
      if (f.w[i] < 1e-12) continue;
      const seed = (at + f.lo + i) >>> 0;
      if (fits(seed, seen)) { out.push({ seed, chance: f.w[i] }); sum += f.w[i]; }
    }
    for (const o of out) o.chance /= sum;
    return out.sort((a, b) => b.chance - a.chance);
  }

  const api = { WINDS, SPAWNS, POWER, towerOf, partsOf, characterOf, spawnOf, onPower, meets, fits, learn, forecast, loosen, middle, width, typicalSpread, plan, explain };
  if (typeof module !== "undefined") module.exports = api;
  else root.DieRise = api;
})(this);
