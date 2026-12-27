// The page: hand sync, planning, the countdown and the "what did you get" form. The maths is in core.js.
{
  const R = DieRise;
  const $ = (id) => document.getElementById(id);
  const WIND = [["北", "North"], ["南", "South"], ["東", "East"], ["西", "West"]];
  const WHO = ["Russman", "Stuhlinger", "Misty", "Marlton"]; // the game's character numbers 0 to 3
  // Both spots of each part, in the map file's order.
  const PARTS = [
    ["Door", "Spawn room", "Next hall, far left"],
    ["Bellows", "Next hall, middle", "High up by the first doors"],
    ["Compressor", "Spawn room", "Next hall, far end"],
    ["Whistle", "Next hall, by the escalator", "Spawn room"],
    ["CO2", "Power floor", "Floor below"],
    ["Cooker", "Power floor", "Floor below"],
    ["Handle", "Floor below", "Power floor"],
  ];
  const BELLOWS = 1; // the one answer the form needs
  const SPAWN_ROOM = [[0, 0], [2, 0], [3, 1]]; // part, and the spot that is in the spawn room
  const LIMITS = [60000, 300000, 900000];
  const LEAD = 8000; // earliest countdown
  const QUICK = [3000, 10000]; // the button for right now aims between these, in ms
  const KNOWN = 160; // ms: below this the timing counts as learned
  const KEY = "die-rise-timer-1";

  const blank = () => ({ spawn: [], character: null, parts: Array(7).fill(null), seed: null });
  const state = {
    goal: { tower: [null, null, null, null], parts: Array(7).fill(null), maxPower: 1, spawns: [] },
    sync: null, // { offset, reach }
    tries: [], // [{ at, seen }]
    last: null, // time of the restart that is waiting for "what did you get"
    seen: blank(),
  };
  try {
    const old = JSON.parse(localStorage.getItem(KEY));
    if (old && old.goal) for (const k in state) if (k in old) state[k] = k === "goal" ? { ...state.goal, ...old.goal } : old[k];
    // An earlier version also saved restarts that weren't timed.
    state.tries = state.tries.filter((t) => !t.loose);
    if (old && old.loose) state.last = null;
    // It also used to take one spawn only.
    if (!Array.isArray(state.seen.spawn)) state.seen.spawn = state.seen.spawn === null ? [] : [state.seen.spawn];
  } catch {}
  const store = () => { try { localStorage.setItem(KEY, JSON.stringify(state)); } catch {} };

  // One steady clock in ms that carries on across reloads.
  const clock = () => performance.timeOrigin + performance.now();
  let model = null, target = null, plans = [], planned = 0;

  // ---- Small helpers
  const pct = (x) => (x > 0.995 && x < 1 ? "99%" : x < 0.01 ? "under 1%" : Math.round(x * 100) + "%");
  const mmss = (ms) => {
    const t = Math.max(0, ms) / 1000, m = Math.floor(t / 60);
    return m + ":" + String(Math.floor(t % 60)).padStart(2, "0");
  };
  function uptimeText(ms) {
    const s = Math.floor(ms / 1000), two = (n) => String(n).padStart(2, "0");
    return `${Math.floor(s / 86400)}:${two(Math.floor(s / 3600) % 24)}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}`;
  }
  // Days are optional, as in Task Manager: "4:15:07:20" or "15:07:20". Gives seconds, or null.
  function readUptime(text) {
    const p = text.trim().split(/[:.\s]+/);
    if (p.length < 3 || p.length > 4 || p.some((x) => !/^\d{1,3}$/.test(x))) return null;
    const [d, h, m, s] = p.length === 3 ? [0, ...p.map(Number)] : p.map(Number);
    return h > 23 || m > 59 || s > 59 ? null : ((d * 24 + h) * 60 + m) * 60 + s;
  }
  const toggle = (list, i) => (list.includes(i) ? list.filter((x) => x !== i) : [...list, i]);
  const press = (el, on) => el.setAttribute("aria-pressed", on);

  // ---- Learning and planning
  function relearn() {
    model = state.sync ? R.learn(state.sync, state.tries, clock()) : null;
  }
  const forecast = (at) => R.forecast(model, at);
  function replan() {
    plans = [];
    if (model && !target) {
      const now = clock(), f = forecast(now + 60000), w = R.width(f);
      if (w <= KNOWN) {
        const p = R.plan(f, state.goal, now + LEAD, LIMITS);
        plans = p.runs;
        plans.base = p.base;
      } else plans.learn = true;
      planned = now;
    }
    drawPlans();
  }
  let waiting = 0;
  function soon() { clearTimeout(waiting); waiting = setTimeout(replan, 60); }

  function drawPlans() {
    const box = $("plans");
    box.textContent = "";
    $("stop").hidden = !target;
    $("anytime").hidden = !!target || !model || !!plans.learn || plans.base === 1;
    $("missed").textContent = "";
    drawStrip();
    if (target || !model) return;
    const add = (big, small, fn) => {
      const b = document.createElement("button"), t = document.createElement("b");
      t.textContent = big;
      b.append(t, small);
      b.type = "button";
      b.onclick = fn;
      box.append(b);
      return b;
    };
    if (plans.learn) return void add("Test restart", "Counts down 10 seconds", () => arm(clock() + 10000, null));
    let kind = 0;
    for (const p of plans) {
      if (p.length !== kind) {
        const h = document.createElement("h2");
        kind = p.length;
        h.textContent = kind === 1 ? "Single good milliseconds" : kind + " ms in a row";
        box.append(h);
      }
      const b = add(pct(p.chance), "", () => arm(p.at, p.chance, p.length));
      b.dataset.at = p.at;
    }
  }

  // The 61 milliseconds around the press: tall marks give your RNG, short ones don't.
  function drawStrip() {
    const box = $("strip");
    box.hidden = !target || target.chance === null;
    if (box.hidden) return;
    const seed = middle(target.at);
    let marks = "";
    for (let d = -30; d <= 30; d++) marks += `<i class="${R.meets((seed + d) >>> 0, state.goal) ? "hit" : ""}${d ? "" : " aim"}"></i>`;
    $("marks").innerHTML = marks;
  }

  // ---- Countdown. Beeps are booked ahead on the audio clock, so a busy or hidden page can't make them late.
  let audio = null, booked = [];
  function sound() {
    try {
      audio = audio || new (window.AudioContext || window.webkitAudioContext)();
      audio.resume();
    } catch { audio = null; }
  }
  function book() {
    if (!audio || !target || booked.length || audio.state !== "running") return;
    const now = performance.now(), s = audio.getOutputTimestamp ? audio.getOutputTimestamp() : {};
    const good = s.performanceTime > 0 && Math.abs(s.performanceTime - now) < 1000;
    const zero = good ? s.contextTime - s.performanceTime / 1000 : audio.currentTime - now / 1000;
    for (let i = 4; i >= 0; i--) {
      const when = zero + (target.at - performance.timeOrigin - i * 1000) / 1000;
      if (when < audio.currentTime + 0.01) continue;
      const o = audio.createOscillator(), g = audio.createGain();
      o.frequency.value = i ? 660 : 1320;
      g.gain.setValueAtTime(0.35, when);
      g.gain.setValueAtTime(0.35, when + (i ? 0.05 : 0.14));
      g.gain.linearRampToValueAtTime(0, when + (i ? 0.06 : 0.16));
      o.connect(g).connect(audio.destination);
      o.start(when);
      o.stop(when + 0.2);
      booked.push(o);
    }
  }
  function silence() {
    for (const o of booked) try { o.stop(); } catch {}
    booked = [];
  }
  function arm(at, chance, length) {
    if (at < clock() + 2000) return replan();
    sound();
    silence();
    target = { at, chance, length };
    drawPlans();
    tick();
  }
  function finish() {
    state.last = target.at;
    state.seen = blank();
    target = null;
    booked = [];
    store();
    drawForm();
    drawResult();
    replan();
  }
  function tick() {
    const now = clock(), left = target ? target.at - now : null;
    if (target && left < 5000) book();
    if (target && left < -1200) finish();
    if (!target && model && !plans.learn && (now - planned > 30000 || plans.some((p) => p.at - now < 5000))) replan();
  }
  function draw() {
    const now = clock();
    const left = target ? target.at - now : null;
    $("count").textContent = target
      ? left > 0 ? (left >= 60000 ? mmss(left) : (Math.ceil(left / 100) / 10).toFixed(1)) : "GO"
      : model ? "Ready" : "Sync";
    [...$("lamps").children].forEach((el, i) => el.classList.toggle("on", !!target && left <= (4 - i) * 1000));
    document.querySelector(".clock").classList.toggle("now", !!target && left <= 0);
    for (const b of $("plans").children) if (b.dataset.at) b.lastChild.data = "Restart in " + mmss(b.dataset.at - now);
    let say = "Sync to your PC’s uptime to start.";
    if (target) {
      say = "Press your restart key on the long beep, at uptime " + uptimeText(middle(target.at)) + ". ";
      if (target.chance !== null) say += `${target.length} good ms in a row, ${pct(target.chance)} chance of your RNG.`;
    } else if (model && plans.learn) say = "Do a test restart, then fill in what you got below. The page needs a few of these to learn your timing.";
    else if (model && plans.base === 1) say = "Any restart gives you this RNG. Choose something more exact to time it.";
    else if (model && !plans.length && plans.base !== undefined) say = "No good moment in the next 15 minutes. Loosen your choice.";
    else if (model) say = `Pick a moment to restart. A random restart gives your RNG ${pct(plans.base || 0)} of the time.`;
    if ($("say").textContent !== say) $("say").textContent = say;
    requestAnimationFrame(draw);
  }
  // The middle of the forecast, as an uptime. Remembered, because the countdown asks on every frame.
  let mid = {};
  function middle(at) {
    if (mid.at !== at || mid.model !== model) {
      const f = forecast(at);
      mid = { at, model, uptime: Math.round(at + f.lo + R.middle(f)) % 4294967296 };
    }
    return mid.uptime;
  }

  // ---- Sync
  $("sync").onclick = () => {
    const now = clock(), s = readUptime($("uptime").value);
    if (s === null) return void ($("synced").textContent = "Type it as Task Manager shows it, such as 4:15:07:20.");
    // Task Manager repaints about once a second, so the true uptime is a little past what it shows.
    state.sync = { offset: s * 1000 + 500 - now, reach: 2500 };
    state.tries = [];
    state.last = null;
    target = null;
    silence();
    store();
    refresh();
  };
  $("uptime").onkeydown = (e) => { if (e.key === "Enter") $("sync").click(); };
  // Right now: the best stretch that a countdown can still reach within 10 seconds.
  $("quick").onclick = () => {
    const now = clock(), p = R.plan(forecast(now), state.goal, now + QUICK[0], [QUICK[1] - QUICK[0]]);
    if (!p.runs.length) return void ($("missed").textContent = "No good moment in the next 10 seconds. Press again to look further, or loosen your choice.");
    const best = p.runs.reduce((a, b) => (b.chance > a.chance ? b : a));
    arm(best.at, best.chance, best.length);
  };
  $("stop").onclick = () => { target = null; silence(); replan(); };
  $("reset").onclick = () => {
    Object.assign(state, { sync: null, tries: [], last: null, seen: blank() });
    target = null;
    silence();
    store();
    refresh();
  };
  function drawKnown() {
    $("synced").textContent = state.sync ? "Synced." : "";
    let t = "";
    if (model && state.tries.length) {
      const w = R.width(forecast(clock()));
      const n = state.tries.length + (state.tries.length === 1 ? " restart saved. " : " restarts saved. ");
      if (state.tries.length > 2 && !model.matches) t = n + "The last one doesn’t match your timing. Check it, or sync again.";
      else t = n + (w <= KNOWN ? `Your presses land within about ${Math.round(w / 2)} ms.` : "Still learning your timing.");
    }
    $("known").textContent = t;
  }

  // ---- Goal
  const tile = (i, body) => `<div class="tile"><span lang="zh">${i === null ? "＊" : WIND[i][0]}</span>${body}</div>`;
  function drawGoal() {
    $("power").value = state.goal.maxPower;
    $("tower").innerHTML = state.goal.tower
      .map((v, i) =>
        tile(v, `<select id="punch${i}" aria-label="Punch ${i + 1}"><option value="">Any</option>${WIND.map((w, k) => `<option value="${k}"${v === k ? " selected" : ""}>${w[1]}</option>`).join("")}</select>`),
      )
      .join("");
    $("parts").innerHTML = PARTS.map((p, i) =>
      `<div class="part"><b>${p[0]}</b><div class="seg">${[null, 0, 1]
        .map((v) => `<button type="button" id="goal${i}-${v}" data-i="${i}" data-v="${v}" aria-pressed="${state.goal.parts[i] === v}">${v === null ? "Any" : p[v + 1]}</button>`)
        .join("")}</div></div>`,
    ).join("");
    for (const g of $("wanted").querySelectorAll(".spot")) press(g, state.goal.spawns.includes(+g.dataset.s));
    $("spawnlist").textContent = state.goal.spawns.length ? "Spawn " + state.goal.spawns.map((i) => i + 1).sort((a, b) => a - b).join(", ") : "Any spawn";
    $("anyspawn").hidden = !state.goal.spawns.length;
    const few = R.onPower(R.POWER.map((s, i) => (state.goal.parts[i] !== null ? state.goal.parts[i] : s === null ? 0 : 1 - s)));
    $("odds").textContent = few > state.goal.maxPower ? "These part spots break your power floor limit, so nothing can match." : "";
  }
  function goalChanged() {
    store();
    if (target && target.chance !== null) { target = null; silence(); } // it was planned for the old choice
    drawGoal();
    drawResult();
    soon();
  }
  $("power").onchange = (e) => { state.goal.maxPower = +e.target.value; goalChanged(); };
  $("tower").onchange = (e) => {
    const i = +e.target.id.slice(5), v = e.target.value === "" ? null : +e.target.value, t = state.goal.tower;
    if (v !== null) t.forEach((x, k) => { if (x === v) t[k] = null; }); // each side is punched once
    t[i] = v;
    goalChanged();
    $("punch" + i).focus();
  };
  DieRiseMaps.room($("wanted"), R.SPAWNS);
  const chooseWanted = (e) => {
    const g = e.target.closest(".spot");
    if (!g || (e.type !== "click" && e.key !== "Enter" && e.key !== " ")) return;
    e.preventDefault();
    state.goal.spawns = toggle(state.goal.spawns, +g.dataset.s);
    goalChanged();
  };
  $("wanted").onclick = chooseWanted;
  $("wanted").onkeydown = chooseWanted;
  $("anyspawn").onclick = () => { state.goal.spawns = []; goalChanged(); };
  $("parts").onclick = (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    state.goal.parts[b.dataset.i] = b.dataset.v === "null" ? null : +b.dataset.v;
    goalChanged();
    $(b.id).focus();
  };

  // ---- What did you get?
  $("who").innerHTML = WHO.map((n, i) => `<button type="button" data-c="${i}">${n}</button>`).join("");
  $("see").innerHTML = SPAWN_ROOM.map(([p, v]) =>
    `<div class="part"><b>${PARTS[p][0]}</b><div class="seg"><button type="button" data-p="${p}" data-v="null">Not checked</button><button type="button" data-p="${p}" data-v="${v}">There</button><button type="button" data-p="${p}" data-v="${1 - v}">Not there</button></div></div>`,
  ).join("");
  const spots = (i, choices) =>
    `<div class="part"><b>${PARTS[i][0]}</b><div class="seg">${choices.map((v) => `<button type="button" data-p="${i}" data-v="${v}">${v === null ? "Not checked" : PARTS[i][v + 1]}</button>`).join("")}</div></div>`;
  $("need").innerHTML = spots(BELLOWS, [0, 1]);
  $("found").innerHTML = [4, 5, 6].map((i) => spots(i, [null, 0, 1])).join("");
  DieRiseMaps.room($("room"), R.SPAWNS);
  DieRiseMaps.top($("top"));
  DieRiseMaps.low($("low"));

  function drawForm() {
    const s = state.seen;
    for (const b of $("who").children) press(b, s.character === +b.dataset.c);
    for (const b of document.querySelectorAll("#need button, #see button, #found button")) press(b, String(s.parts[b.dataset.p]) === b.dataset.v);
    for (const g of $("room").querySelectorAll(".spot")) press(g, s.spawn.includes(+g.dataset.s));
    if (document.activeElement !== $("seed")) $("seed").value = s.seed ?? "";
  }
  function seenChanged() { store(); drawForm(); drawResult(); }
  $("who").onclick = (e) => {
    const b = e.target.closest("button");
    if (b) { state.seen.character = state.seen.character === +b.dataset.c ? null : +b.dataset.c; seenChanged(); }
  };
  $("need").onclick = $("see").onclick = $("found").onclick = (e) => {
    const b = e.target.closest("button");
    if (b) { state.seen.parts[b.dataset.p] = b.dataset.v === "null" ? null : +b.dataset.v; seenChanged(); }
  };
  const chooseSpawn = (e) => {
    const g = e.target.closest(".spot");
    if (g && (e.type === "click" || e.key === "Enter" || e.key === " ")) {
      e.preventDefault();
      state.seen.spawn = toggle(state.seen.spawn, +g.dataset.s);
      seenChanged();
    }
  };
  $("room").onclick = chooseSpawn;
  $("room").onkeydown = chooseSpawn;
  $("seed").oninput = (e) => {
    const t = e.target.value.trim();
    state.seen.seed = /^\d{1,10}$/.test(t) && +t < 4294967296 ? +t : null;
    seenChanged();
  };

  // The most likely value among weighted seeds: [value, chance].
  function likeliest(list, of) {
    const sum = new Map();
    for (const x of list) { const k = of(x.seed); sum.set(k, (sum.get(k) || 0) + x.chance); }
    return [...sum].sort((a, b) => b[1] - a[1])[0];
  }
  function drawResult() {
    const s = state.seen, box = $("result");
    const some = s.seed !== null || s.parts[BELLOWS] !== null;
    $("save").disabled = !(state.last && model && some);
    $("skip").disabled = !state.last;
    if (!state.last || !model) return void (box.innerHTML = "<p>Your tower order and part spots will show here after a restart.</p>");
    if (!some) return void (box.innerHTML = "<p>Choose where the bellows is to start.</p>");
    const f = forecast(state.last);
    const list = s.seed !== null ? [{ seed: s.seed, chance: 1 }] : R.explain(f, state.last, s);
    if (!list.length) return void (box.innerHTML = "<p>No seed near that moment fits. Check your choices, or discard this restart.</p>");
    const keep = list.reduce((n, x) => n + (R.meets(x.seed, state.goal) ? x.chance : 0), 0);
    const [order, sure] = likeliest(list, (x) => R.towerOf(x).join(""));
    const verdict = keep >= 0.9 ? "Keep it" : keep <= 0.1 ? "Restart" : `${pct(keep)} chance this fits your RNG`;
    const rows = PARTS.map((p, i) => {
      const [v, c] = likeliest(list, (x) => R.partsOf(x)[i]);
      return `<li>${p[0]}: ${p[v + 1].toLowerCase()} (${pct(c)})</li>`;
    }).join("");
    box.innerHTML = `<div class="verdict">${verdict}</div><p>Tower order, ${pct(sure)} sure:</p><div class="tiles">${[...order].map((k) => tile(+k, `<b>${WIND[k][1]}</b>`)).join("")}</div><ul>${rows}</ul>` +
      (sure < 0.9 ? "<p>Add your spawn, your character, another part or the exact seed to be surer.</p>" : "");
  }
  $("save").onclick = () => {
    state.tries.push({ at: state.last, seen: state.seen });
    state.tries = state.tries.slice(-12);
    state.last = null;
    state.seen = blank();
    store();
    refresh();
    scrollTo({ top: 0 });
  };
  $("skip").onclick = () => { state.last = null; state.seen = blank(); store(); refresh(); };

  // ---- Chances worked out ahead, for presses that vary by 20 ms: [goal, random, timed within a minute]
  $("bars").innerHTML = [
    ["1 or fewer movable parts on the power floor", 50, 58],
    ["First punch of the tower order", 25, 40],
    ["One exact tower order", 3.9, 12],
    ["One exact tower order and 1 or fewer parts", 2, 9],
  ]
    .map(([t, a, b]) => `<div class="bar">${t}<div class="yes" style="width:${b * 1.6}%">${b}%</div><div class="no" style="width:${a * 1.6}%">${a}%</div></div>`)
    .join("");

  function refresh() { relearn(); drawKnown(); drawForm(); drawResult(); replan(); }
  drawGoal();
  refresh();
  draw();
  // A worker's timer keeps going when the game covers the page.
  try {
    const w = new Worker(URL.createObjectURL(new Blob(["setInterval(()=>postMessage(0),200)"], { type: "text/javascript" })));
    w.onmessage = tick;
    w.onerror = () => setInterval(tick, 200);
  } catch { setInterval(tick, 200); }
}
