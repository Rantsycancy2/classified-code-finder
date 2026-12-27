// Classified code finder: the page itself.
//
// What happens when you type:
//   1. readInputs   checks the boxes and turns them into numbers.
//   2. findMatches  finds every set of four codes that fits what you typed.
//   3. showSets     shows the set, or both sets if two fit, with how many times to hit each number.
//
// The panel numbers and one full code leave about 44 sets. Adding a second code settles it: with
// codes 1 and 2, one set is left in 97% of games, and nearly all the rest leave two.
{
  // ---------- Settings ----------

  const MOST_SETS_SHOWN = 2; // with more than this, ask for another digit instead
  const FEWEST_DIGITS = 4; // code digits needed before searching

  // With fewer code digits than this, a mistyped digit can still match some other set.
  const DIGITS_TO_CATCH_TYPOS = 7;

  const TYPING_PAUSE_MS = 120; // wait this long after typing before searching
  const WORKERS = Math.max(1, Math.min(6, (navigator.hardwareConcurrency || 2) - 1));

  const CODE_NAMES = ["1 Shi No Numa", "2 Der Riese", "3 Shangri-La", "4 Kino der Toten"];
  const INPUT_IDS = ["dials", "code1", "code2", "code3", "code4"];
  const EXAMPLE = { dials: "0288", code1: "7268", code2: "1794" };

  // Remembers in this browser that you have used the page, so the example only shows once.
  const VISITED_KEY = "classified-timing-v1-seen";

  // ---------- Small helpers ----------

  const element = (id) => document.getElementById(id);
  const fourDigits = (code) => String(code).padStart(4, "0");
  const toDigits = (text) => [...text].map(Number);
  const setStatus = (text) => (element("status").textContent = text);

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

  // Returns the typed values, or { problem } with what to tell the player.
  function readInputs() {
    const panelText = element("dials").value.trim();
    const codeTexts = [1, 2, 3, 4].map((n) => element("code" + n).value.trim());

    if (!/^\d{4}$/.test(panelText)) {
      return { problem: "Start with the four numbers on the code panel." };
    }
    if (codeTexts.some((text) => text && !/^[\d?]{4}$/.test(text))) {
      return { problem: "Each code needs four characters. Use ? for a digit you don’t know." };
    }

    const typedCodes = codeTexts.map((text) => text || "????");
    const knownDigits = typedCodes.join("").replace(/\?/g, "").length;
    if (knownDigits < FEWEST_DIGITS) {
      return { problem: "Now add the codes you have found. Codes 1 and 2 are enough." };
    }
    return { panel: toDigits(panelText), typedCodes, knownDigits };
  }

  // ---------- 2. Finding every set that fits ----------

  let workers = [];

  function stopSearch() {
    workers.forEach((worker) => worker.terminate());
    workers = [];
  }

  // Shares the search between several workers. Resolves to a list of sets, each with four codes.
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
    const sets = (await Promise.all(searches)).flat();

    // Very rarely, two different states give the same codes. Keep one of each.
    const unique = new Map(sets.map((codes) => [codes.join(), codes]));
    return [...unique.values()];
  }

  // ---------- 3. Showing the result ----------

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

  function setHtml(title, codes, index) {
    return `
      <div class="set ${index === 1 ? "second" : ""}">
        <h3>${title}</h3>
        <div class="row">${codes}</div>
      </div>`;
  }

  function showNoSets() {
    const codes = CODE_NAMES.map((name) => codeHtml(name)).join("");
    element("sets").innerHTML = setHtml("Your codes will show here", codes, 0);
  }

  // Draws one set. `panelAtStart` is what the panel shows when you begin entering it.
  function drawSet(title, set, panelAtStart, index) {
    let panelNow = panelAtStart;
    const codes = set.map((code, i) => {
      const digits = toDigits(fourDigits(code));
      const hits = hitsNeeded(panelNow, digits);
      panelNow = digits;
      return codeHtml(CODE_NAMES[i], fourDigits(code), hits);
    });
    return setHtml(title, codes.join(""), index);
  }

  function showSets(sets, panel) {
    const [first, second] = sets;
    if (!second) {
      element("sets").innerHTML = drawSet("Enter this set", first, panel, 0);
      return;
    }

    // Two sets fit. If the first is wrong, its first code that differs from the second lights red.
    // The panel still shows that code, so the hits for the second set start from there.
    const redCode = first.findIndex((code, i) => code !== second[i]);
    const panelAfterRed = toDigits(fourDigits(first[redCode]));
    element("sets").innerHTML =
      drawSet("Try this first", first, panel, 0) +
      drawSet(`If code ${redCode + 1} lights red, start over with this`, second, panelAfterRed, 1);
  }

  function describeResult(sets, knownDigits) {
    if (showingExample) return "This is an example. Press New game to type your own numbers.";
    if (sets.length === 0) return "No set fits. Check the panel numbers and the codes.";
    if (sets.length > MOST_SETS_SHOWN) {
      return `${sets.length} sets still fit. Add another code, or any digits of one.`;
    }
    const typoWarning =
      knownDigits < DIGITS_TO_CATCH_TYPOS ? " Check your digits, as a typo could still match." : "";
    if (sets.length === 2) return "Two sets fit, and each is equally likely." + typoWarning;
    return "Only one set fits." + typoWarning;
  }

  // ---------- Putting it together ----------

  let latestRun = 0;

  async function update() {
    const thisRun = ++latestRun;

    const inputs = readInputs();
    if (inputs.problem) {
      stopSearch();
      showNoSets();
      setStatus(inputs.problem);
      return;
    }

    setStatus("Searching…");
    let sets;
    try {
      sets = await findMatches(inputs);
    } catch {
      if (thisRun !== latestRun) return;
      showNoSets();
      setStatus("The search could not run in this browser. Try a current Chrome, Edge or Firefox.");
      return;
    }
    if (thisRun !== latestRun) return; // something newer was typed during the search

    if (sets.length === 0 || sets.length > MOST_SETS_SHOWN) showNoSets();
    else showSets(sets, inputs.panel);
    setStatus(describeResult(sets, inputs.knownDigits));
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

  // ---------- Start ----------

  // Show the example on a first visit.
  if (!loadSaved(VISITED_KEY)) {
    showingExample = true;
    for (const id in EXAMPLE) element(id).value = EXAMPLE[id];
  }
  update();
}
