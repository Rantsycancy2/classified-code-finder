// Classified code finder: the page itself.
//
// What happens when you type:
//   1. readInputs   checks the boxes and turns them into numbers.
//   2. findMatches  finds every set of codes that fits the panel numbers and the code you typed.
//                   About 43 sets fit a typical game.
//   3. rankMatches  puts the sets whose seed is closest to your uptime first.
//   4. showSets     shows the best two, with how many times to hit each number.
//
// When you press "This set worked", the page remembers how far that seed was from the uptime you
// typed. learnTiming uses those saved games to make the ranking more accurate.
{
  // ---------- Settings ----------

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
  const DIGITS_FOR_PROOF = 7; // with this many code digits, a lone match can't be a coincidence

  const TYPING_PAUSE_MS = 120; // wait this long after typing before searching
  const WORKERS = Math.max(1, Math.min(6, (navigator.hardwareConcurrency || 2) - 1));

  const CODE_NAMES = ["1 Shi No Numa", "2 Der Riese", "3 Shangri-La", "4 Kino der Toten"];
  const INPUT_IDS = ["uptime", "dials", "code1", "code2", "code3", "code4"];
  const EXAMPLE = { uptime: "1:02:30:15", dials: "0288", code2: "1794" };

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
  function readInputs() {
    const uptimeText = element("uptime").value.trim();
    const uptime = parseUptime(uptimeText);
    const panelText = element("dials").value.trim();
    const codeTexts = [1, 2, 3, 4].map((n) => element("code" + n).value.trim());

    if (uptime === null) {
      return {
        problem: uptimeText
          ? "Type the uptime as days:hours:minutes:seconds, like 5:07:49:47."
          : "Start with the PC uptime at the reset.",
      };
    }
    if (!/^\d{4}$/.test(panelText)) {
      return { problem: "Now type the four numbers on the code panel." };
    }
    if (codeTexts.some((text) => text && !/^[\d?]{4}$/.test(text))) {
      return { problem: "Each code needs four characters. Use ? for a digit you don’t know." };
    }

    const typedCodes = codeTexts.map((text) => text || "????");
    const knownDigits = typedCodes.join("").replace(/\?/g, "").length;
    if (knownDigits < 4) {
      return { problem: "Now add the four digits of the Main Offices code." };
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

  // ---------- 4. Showing the result ----------

  let shownSets = []; // the one or two sets on screen
  let showingExample = false;

  // Each hit adds 1 to a panel number, and 9 goes back to 0.
  const hitsNeeded = (from, to) => to.map((digit, i) => (digit - from[i] + 10) % 10);

  function setTitle(set, index, proven) {
    if (proven) return "The only set that fits";
    if (index === 0) return `Try this first (${percent(set.chance)})`;
    return `If the first code lights red (${percent(set.chance)})`;
  }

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

  function showNoSets() {
    shownSets = [];
    const codes = CODE_NAMES.map((name) => codeHtml(name)).join("");
    element("sets").innerHTML = setHtml("Your codes will show here", "", codes, 0);
  }

  function showSets(ranked, panel, proven) {
    shownSets = ranked.slice(0, 2);
    let panelAtStart = panel; // what the panel shows when you begin entering a set

    const html = shownSets.map((set, index) => {
      let panelNow = panelAtStart;
      const codes = set.codes.map((code, i) => {
        const digits = toDigits(fourDigits(code));
        const hits = hitsNeeded(panelNow, digits);
        panelNow = digits;
        return codeHtml(CODE_NAMES[i], fourDigits(code), hits);
      });

      // You only need the second set if the first set's first code lit red, and that code
      // is still showing on the panel.
      panelAtStart = toDigits(fourDigits(set.codes[0]));

      const saved = isSaved(set.seed);
      const button = showingExample
        ? ""
        : `<button type="button" id="worked${index}" data-set="${index}" ${saved ? "disabled" : ""}>
             ${saved ? "Timing saved" : "This set worked"}
           </button>`;
      return setHtml(setTitle(set, index, proven), button, codes.join(""), index);
    });
    element("sets").innerHTML = html.join("");
  }

  function describeResult(best, timing, proven) {
    const askForDigit = " One digit of another code would settle most doubts.";
    const distance = seconds(best.offBy);

    if (showingExample) return "This is an example. Press New game to type your own numbers.";
    if (proven) return "One match, from the numbers alone.";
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

  function showTiming() {
    const { learned, usualGap, gamesUsed, gamesSeen } = learnTiming();
    let text = "Timing not learned yet. Until it is, the percentages are rough.";
    if (learned) {
      const count = gamesUsed === gamesSeen ? gamesSeen : `${gamesUsed} of ${gamesSeen}`;
      const games = gamesSeen > 1 ? "games" : "game";
      const side = usualGap < 0 ? "before" : "after";
      text = `Timing learned from ${count} saved ${games}: the seed falls ${seconds(usualGap)} s ${side} the uptime you type.`;
    } else if (gamesSeen > 0) {
      text = "Your saved games disagree about the timing. Save another one.";
    }
    element("timing").textContent = text;
    element("forget").hidden = savedGames.length === 0;
  }

  // ---------- Putting it together ----------

  let latestRun = 0;

  async function update() {
    const thisRun = ++latestRun;
    showTiming();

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
      setStatus("No set fits. Check the panel numbers and the code.");
      return;
    }

    const timing = learnTiming();
    const ranked = rankMatches(matches, inputs.uptime, timing);
    const proven = ranked.length === 1 && inputs.knownDigits >= DIGITS_FOR_PROOF;
    showSets(ranked, inputs.panel, proven);
    setStatus(describeResult(ranked[0], timing, proven));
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
    element("uptime").focus();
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
    showTiming();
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
