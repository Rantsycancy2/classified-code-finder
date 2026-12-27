// The background search. Several copies run at once, each on its own share of the possible states,
// so the page doesn't freeze.

importScripts("generator.js");

// Compares a code such as 791 with what was typed, such as "07?1". "?" matches any digit.
function codeFits(code, typed) {
  const digits = String(code).padStart(4, "0");
  for (let i = 0; i < 4; i++) {
    if (typed[i] !== "?" && typed[i] !== digits[i]) return false;
  }
  return true;
}

// Rolls the four codes that follow the panel numbers. Returns null as soon as one doesn't fit.
function rollCodes(stateAfterPanel, typedCodes) {
  const codes = [];
  let state = stateAfterPanel;
  while (codes.length < CODES) {
    state = nextState(state);
    const code = rollFromState(state, POSSIBLE_CODES);
    if (codes.includes(code)) continue; // the game rolls again if it repeats a code
    if (!codeFits(code, typedCodes[codes.length])) return null;
    codes.push(code);
  }
  return codes;
}

// Tries every state that could have produced the first panel number, and keeps those that
// also produce the other three panel numbers and the typed codes.
//
// The first panel number depends only on the state's top 15 bits. The page has already worked out
// which top-bit values give the right number, and this copy checks those from `from` up to `to`.
function search({ panel, typedCodes, from, to }) {
  const LOWER_VALUES = 2 ** 17; // each top-15-bit value has this many possible lower 17 bits
  const matches = [];

  for (let topBits = from; topBits < to; topBits++) {
    for (let lowerBits = 0; lowerBits < LOWER_VALUES; lowerBits++) {
      const firstState = topBits * LOWER_VALUES + lowerBits;

      const secondState = nextState(firstState);
      if (rollFromState(secondState, 10) !== panel[1]) continue;

      const thirdState = nextState(secondState);
      if (rollFromState(thirdState, 10) !== panel[2]) continue;

      const fourthState = nextState(thirdState);
      if (rollFromState(fourthState, 10) !== panel[3]) continue;

      const codes = rollCodes(fourthState, typedCodes);
      if (codes) matches.push({ seed: seedFromPanelState(previousState(firstState)), codes });
    }
  }
  return matches;
}

onmessage = (event) => postMessage(search(event.data));
