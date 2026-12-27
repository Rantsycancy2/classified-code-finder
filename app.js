// Classified code finder: the page itself.
//
// What happens when you type:
//   1. readInputs   checks the boxes and turns them into numbers.
//   2. findMatches  finds every set of four codes that fits the panel numbers and typed codes.
//   3. rankMatches  if you typed an uptime, puts the sets that fit it best first.
//   4. showSets     shows one or two sets, with how many times to hit each number.
//
// Uptime is optional. The panel numbers and one full code leave about 44 sets:
//   - Without uptime, a second code settles it. With codes 1 and 2, one set is left in 97% of games,
//     and nearly all the rest leave two.
//   - With uptime, one code is usually enough, because the 44 sets come from different times.
//
// When you press "This set worked", the page remembers how far that set was from the uptime you
// typed. learnTiming uses those saved games to make the ranking more accurate.
{
  // ---------- Settings ----------

  const MOST_SETS_SHOWN = 2; // without uptime, ask for another digit if more than this fit
  const FEWEST_DIGITS = 4; // code digits needed before searching

  // With fewer code digits than this, a mistyped digit can still match some other set.
  const DIGITS_TO_CATCH_TYPOS = 7;

  // The game's seed is the low 32 bits of Windows' timer, which ticks 10 million times a second.
  const TICKS_PER_SECOND = 10000000;
  const TICKS_PER_MS = TICKS_PER_SECOND / 1000;
  const TIMER_CYCLE = 2 ** 32; // the seed value wraps to 0 after this many ticks, about 7 minutes

  // How far off (in ms) a seed can be from its usual place and still look likely.
  const SPREAD_NOT_LEARNED = 2500;
  const SPREAD_FEW_GAMES = 700; // smallest allowance with 1 to 3 saved games
  const SPREAD_MANY_GAMES = 400; // smallest allowance with 4 or more
  const MANY_GAMES = 4;

  const GAMES_TO_LEARN_FROM = 8; // only the latest saved games count
  const OUTLIER_MS = 3000; // ignore a saved game this far from the middle one

  // Keeps a set far from the usual timing possible, just very unlikely.
  const SMALLEST_LIKELIHOOD = 0.0002;

  const SURE_CHANCE = 0.9; // above this, don't ask for another digit

  const TYPING_PAUSE_MS = 120; // wait this long after typing before searching
  const WORKERS = Math.max(1, Math.min(6, (navigator.hardwareConcurrency || 2) - 1));

  const CODE_NAMES = ["1 Shi No Numa", "2 Der Riese", "3 Shangri-La", "4 Kino der Toten"];
  const INPUT_IDS = ["dials", "code1", "code2", "code3", "code4", "uptime"];
  const EXAMPLE = { dials: "0288", code1: "7268", code2: "1794" };

  // Where this browser keeps your timing. Changing a name would lose what people have saved.
  const SAVED_GAMES_KEY = "classified-timing-v1";
  const VISITED_KEY = "classified-timing-v1-seen";

  // ---------- Small helpers ----------

  const element = (id) => document.getElementById(id);
  const fourDigits = (code) => String(code).padStart(4, "0");
  const toDigits = (text) => [...text].map(Number);
  const seconds = (ms) => (Math.abs(ms) / 1000).toFixed(1);
  const average = (numbers) => numbers.reduce((sum, n) => sum + n, 0) / numbers.length;
  const setStatus = (text) => (element("status").textContent = text);

  function percent(chance) {
    if (chance > 0.99) return "over 99%";
    if (chance < 0.01) return "under 1%";
    return Math.round(chance * 100) + "%";
  }

  // The browser may block saving, for example in private windows. The page still works without it.
  function loadSaved(key) {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  }
  function save(key, value) {
    try {
      localStorage.setItem(key, value);
    } catch {}
  }

  // ---------- 1. Reading the boxes ----------

  // Accepts "5:07:49:47", "7:49:47" or just the digits "5074947". Returns seconds, or null.
  function parseUptime(text) {
    text = text.trim();
    let parts;
    if (/^\d{5,}$/.test(text)) {
      parts = [text.slice(0, -6) || "0", text.slice(-6, -4), text.slice(-4, -2), text.slice(-2)];
    } else {
      parts = text.split(/[^\d]+/).filter(Boolean);
    }
    if (parts.length === 3) parts = ["0", ...parts]; // no days given
    if (parts.length !== 4) return null;

    const [days, hours, minutes, secs] = parts.map(Number);
    if (days > 999 || hours > 23 || minutes > 59 || secs > 59) return null;
    return ((days * 24 + hours) * 60 + minutes) * 60 + secs;
  }

  // Returns the typed values, or { problem } with what to tell the player.
  // `uptime` is null when that box is empty.
  function readInputs() {
    const uptimeText = element("uptime").value.trim();
    const uptime = parseUptime(uptimeText);
    const panelText = element("dials").value.trim();
    const codeTexts = [1, 2, 3, 4].map((n) => element("code" + n).value.trim());

    if (!/^\d{4}$/.test(panelText)) {
      return { problem: "Start with the four numbers on the code panel." };
    }
    if (codeTexts.some((text) => text && !/^[\d?]{4}$/.test(text))) {
      return { problem: "Each code needs four characters. Use ? for a digit you don’t know." };
    }

    if (uptimeText && uptime === null) {
      return {
        problem: "Type the uptime as days:hours:minutes:seconds, like 5:07:49:47, or leave it empty.",
      };
    }

    const typedCodes = codeTexts.map((text) => text || "????");
    const knownDigits = typedCodes.join("").replace(/\?/g, "").length;
    if (knownDigits < FEWEST_DIGITS) {
      return {
        problem:
          uptime === null
            ? "Now add the codes you have found. Codes 1 and 2 are enough."
            : "Now add a code you have found. Code 1 is usually enough with your uptime.",
      };
    }
    return { uptime, panel: toDigits(panelText), typedCodes, knownDigits };
  }

  // ---------- 2. Finding every set that fits ----------

  let workers = [];

  function stopSearch() {
    workers.forEach((worker) => worker.terminate());
    workers = [];
  }

  // Shares the search between several workers. Resolves to a list of { seed, codes }.
  async function findMatches({ panel, typedCodes }) {
    stopSearch(); // newer typing replaces a search that is still running

    // The top 15 bits of the state decide the first panel number, so only a tenth of the
    // 32,768 values can give the number showing.
    const valuesPerDigit = 32768 / 10;
    const start = Math.ceil(panel[0] * valuesPerDigit);
    const end = Math.ceil((panel[0] + 1) * valuesPerDigit);
    const share = (end - start) / WORKERS;

    const searches = [];
    for (let i = 0; i < WORKERS; i++) {
      const worker = new Worker("search-worker.js");
      workers.push(worker);
      searches.push(
        new Promise((resolve, reject) => {
          worker.onmessage = (event) => {
            worker.terminate();
            resolve(event.data);
          };
          worker.onerror = reject;
        }),
      );
      worker.postMessage({
        panel,
        typedCodes,
        from: Math.round(start + i * share),
        to: Math.round(start + (i + 1) * share),
      });
    }
    return (await Promise.all(searches)).flat();
  }

  // ---------- 3. Ranking them by time ----------

  // How many ms after the typed uptime a seed falls. Negative means before it.
  // The half second is there because the uptime you read has its fraction cut off.
  function msFromUptime(seed, uptime) {
    const ticks = seed - (uptime + 0.5) * TICKS_PER_SECOND;
    let gap = ((ticks % TIMER_CYCLE) + TIMER_CYCLE) % TIMER_CYCLE;
    if (gap >= TIMER_CYCLE / 2) gap -= TIMER_CYCLE; // it's closer going the other way round
    return gap / TICKS_PER_MS;
  }

  function rankMatches(matches, uptime, timing) {
    const ranked = matches.map((match) => {
      const gap = msFromUptime(match.seed, uptime);
      const offBy = gap - timing.usualGap;
      // A bell curve: likely when close to the usual timing, unlikely further away.
      const likelihood = Math.exp(-0.5 * (offBy / timing.spread) ** 2) + SMALLEST_LIKELIHOOD;
      return { ...match, gap, offBy, likelihood };
    });

    const total = ranked.reduce((sum, match) => sum + match.likelihood, 0);
    ranked.forEach((match) => (match.chance = match.likelihood / total));
    return ranked.sort((a, b) => b.chance - a.chance || Math.abs(a.offBy) - Math.abs(b.offBy));
  }

  // ---------- Learning your timing ----------

  // Each saved game is { seed, gap }: the seed that worked and its ms from the typed uptime.
  let savedGames = loadGames();

  function loadGames() {
    try {
      const games = JSON.parse(loadSaved(SAVED_GAMES_KEY));
      return games.filter((game) => Number.isFinite(game.seed) && Number.isFinite(game.gap));
    } catch {
      return []; // nothing saved yet, or it can't be read
    }
  }

  const isSaved = (seed) => savedGames.some((game) => game.seed === seed);

  function learnTiming() {
    const gaps = savedGames.slice(-GAMES_TO_LEARN_FROM).map((game) => game.gap);
    if (gaps.length === 0) {
      return { learned: false, usualGap: 0, spread: SPREAD_NOT_LEARNED, gamesUsed: 0, gamesSeen: 0 };
    }

    gaps.sort((a, b) => a - b);
    const middle = gaps[Math.floor(gaps.length / 2)];
    const agreeing = gaps.filter((gap) => Math.abs(gap - middle) <= OUTLIER_MS);
    const usualGap = average(agreeing);
    const deviation = Math.sqrt(average(agreeing.map((gap) => (gap - usualGap) ** 2)));

    // Allow for more error until there are enough games to trust.
    const spread =
      agreeing.length >= MANY_GAMES
        ? Math.max(SPREAD_MANY_GAMES, 1.3 * deviation)
        : Math.max(SPREAD_FEW_GAMES, 2 * deviation);

    return {
      learned: agreeing.length > gaps.length / 2,
      usualGap,
      spread,
      gamesUsed: agreeing.length,
      gamesSeen: gaps.length,
    };
  }

  // Very rarely, two seeds give the same codes. Keep the first of each, which is the likelier one.
  function withoutRepeats(matches) {
    const seen = new Set();
    return matches.filter((match) => {
      const key = match.codes.join();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  // ---------- 4. Showing the result ----------

  let shownSets = []; // the one or two sets on screen
  let showingExample = false;

  // Each hit adds 1 to a panel number, and 9 goes back to 0.
  const hitsNeeded = (from, to) => to.map((digit, i) => (digit - from[i] + 10) % 10);

  function codeHtml(name, code, hits) {
    const drums = [...(code || "––––")].map((digit) => `<b>${digit}</b>`).join("");
    return `
      <div>
        <div class="name">${name}</div>
        <div class="drums" role="img" aria-label="${code || "no code yet"}">${drums}</div>
        <div class="hits">${hits ? `Hits <strong>${hits.join(" ")}</strong>` : "&nbsp;"}</div>
      </div>`;
  }

  function setHtml(title, button, codes, index) {
    return `
      <div class="set ${index === 1 ? "second" : ""}">
        <div class="head"><h3>${title}</h3>${button}</div>
        <div class="row">${codes}</div>
      </div>`;
  }

  // Only shown with an uptime, because without one there is no timing to learn.
  function workedButton(set, index) {
    if (set.gap === undefined || showingExample) return "";
    const saved = isSaved(set.seed);
    return `
      <button type="button" id="worked${index}" data-set="${index}" ${saved ? "disabled" : ""}>
        ${saved ? "Timing saved" : "This set worked"}
      </button>`;
  }

  function showNoSets() {
    shownSets = [];
    const codes = CODE_NAMES.map((name) => codeHtml(name)).join("");
    element("sets").innerHTML = setHtml("Your codes will show here", "", codes, 0);
  }

  // Draws one set. `panelAtStart` is what the panel shows when you begin entering it.
  function drawSet(title, set, panelAtStart, index) {
    let panelNow = panelAtStart;
    const codes = set.codes.map((code, i) => {
      const digits = toDigits(fourDigits(code));
      const hits = hitsNeeded(panelNow, digits);
      panelNow = digits;
      return codeHtml(CODE_NAMES[i], fourDigits(code), hits);
    });
    return setHtml(title, workedButton(set, index), codes.join(""), index);
  }

  function showSets(sets, panel) {
    shownSets = sets.slice(0, MOST_SETS_SHOWN);
    const [first, second] = shownSets;
    if (!second) {
      element("sets").innerHTML = drawSet("Enter this set", first, panel, 0);
      return;
    }

    // If the first set is wrong and the second is right, the first code that differs lights red.
    // The panel still shows that code, so the hits for the second set start from there.
    const redCode = first.codes.findIndex((code, i) => code !== second.codes[i]);
    const panelAfterRed = toDigits(fourDigits(first.codes[redCode]));
    const chance = (set) => (set.chance === undefined ? "" : ` (${percent(set.chance)})`);
    element("sets").innerHTML =
      drawSet("Try this first" + chance(first), first, panel, 0) +
      drawSet(
        `If code ${redCode + 1} lights red, start over with this` + chance(second),
        second,
        panelAfterRed,
        1,
      );
  }

  function describeWithoutUptime(sets) {
    if (sets.length > MOST_SETS_SHOWN) {
      return `${sets.length} sets still fit. Add another code, any digits of one, or your uptime.`;
    }
    return sets.length === 2 ? "Two sets fit, and each is equally likely." : "Only one set fits.";
  }

  function describeWithUptime(sets, timing) {
    if (sets.length === 1) return "Only one set fits.";
    const best = sets[0];
    const distance = seconds(best.offBy);
    const askForDigit = " One digit of another code would settle most doubts.";
    if (Math.abs(best.offBy) > 4 * timing.spread) {
      return `Nothing fits near that uptime. The closest is ${distance} s away, so check it.${askForDigit}`;
    }
    if (timing.learned && best.chance > SURE_CHANCE) {
      return `Good match, ${distance} s from your usual timing.`;
    }
    const reference = timing.learned ? "your usual timing" : "the uptime you typed";
    const advice = best.chance > SURE_CHANCE ? "" : askForDigit;
    return `Likeliest set below, ${distance} s from ${reference}.${advice}`;
  }

  // Says how much the page knows about your timing. Hidden until it matters.
  function showTiming(uptimeTyped) {
    const { learned, usualGap, gamesUsed, gamesSeen } = learnTiming();
    let text = "";
    if (learned) {
      const count = gamesUsed === gamesSeen ? gamesSeen : `${gamesUsed} of ${gamesSeen}`;
      const games = gamesSeen > 1 ? "games" : "game";
      const side = usualGap < 0 ? "before" : "after";
      text = `Timing learned from ${count} saved ${games}: the seed falls ${seconds(usualGap)} s ${side} the uptime you type.`;
    } else if (gamesSeen > 0) {
      text = "Your saved games disagree about the timing. Save another one.";
    } else if (uptimeTyped) {
      text = "Timing not learned yet. Until it is, the percentages are rough.";
    }
    element("timing").textContent = text;
    element("forget").hidden = savedGames.length === 0;
    element("timing-line").hidden = text === "";
  }

  // ---------- Putting it together ----------

  let latestRun = 0;

  async function update() {
    const thisRun = ++latestRun;
    showTiming(element("uptime").value.trim() !== "");

    const inputs = readInputs();
    if (inputs.problem) {
      stopSearch();
      showNoSets();
      setStatus(inputs.problem);
      return;
    }

    shownSets = [];
    setStatus("Searching…");
    let matches;
    try {
      matches = await findMatches(inputs);
    } catch {
      if (thisRun !== latestRun) return;
      showNoSets();
      setStatus("The search could not run in this browser. Try a current Chrome, Edge or Firefox.");
      return;
    }
    if (thisRun !== latestRun) return; // something newer was typed during the search

    if (matches.length === 0) {
      showNoSets();
      setStatus("No set fits. Check the panel numbers and the codes.");
      return;
    }

    const hasUptime = inputs.uptime !== null;
    let sets, description;
    if (hasUptime) {
      const timing = learnTiming();
      sets = withoutRepeats(rankMatches(matches, inputs.uptime, timing));
      description = describeWithUptime(sets, timing);
    } else {
      sets = withoutRepeats(matches);
      description = describeWithoutUptime(sets);
    }

    const showResult = hasUptime || sets.length <= MOST_SETS_SHOWN;
    if (showResult) showSets(sets, inputs.panel);
    else showNoSets();

    if (showingExample) description = "This is an example. Press New game to type your own numbers.";
    else if (sets.length <= MOST_SETS_SHOWN && inputs.knownDigits < DIGITS_TO_CATCH_TYPOS) {
      description += " Check your digits, as a typo could still match.";
    }
    setStatus(description);
  }

  // ---------- Buttons and boxes ----------

  let typingTimer;
  for (const id of INPUT_IDS) {
    element(id).addEventListener("input", () => {
      showingExample = false;
      clearTimeout(typingTimer);
      typingTimer = setTimeout(update, TYPING_PAUSE_MS);
    });
  }

  element("new").addEventListener("click", () => {
    showingExample = false;
    for (const id of INPUT_IDS) element(id).value = "";
    save(VISITED_KEY, "1");
    update();
    element("dials").focus();
  });

  // "This set worked"
  element("sets").addEventListener("click", (event) => {
    const button = event.target.closest("[data-set]");
    const set = button && shownSets[button.dataset.set];
    if (!set || isSaved(set.seed)) return;

    savedGames.push({ seed: set.seed, gap: set.gap });
    save(SAVED_GAMES_KEY, JSON.stringify(savedGames));
    for (const other of document.querySelectorAll("[data-set]")) other.disabled = true;
    button.textContent = "Timing saved";
    showTiming(true);
  });

  element("forget").addEventListener("click", () => {
    savedGames = [];
    save(SAVED_GAMES_KEY, "[]");
    update();
  });

  // ---------- Start ----------

  // Show the example on a first visit.
  if (savedGames.length === 0 && !loadSaved(VISITED_KEY)) {
    showingExample = true;
    for (const id in EXAMPLE) element(id).value = EXAMPLE[id];
  }
  update();
}
