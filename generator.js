// How Black Ops 4 makes its random numbers on Classified.
// Both the page (app.js) and the background search (search-worker.js) use this file.
//
// The game keeps one 32-bit number, called the "state" here. Every random roll changes the
// state in a fixed way and then reads the result from it. If you know the state at any moment,
// you know every roll that comes after it.

const MULTIPLIER = 214013;
const INCREMENT = 2531011;

// Multiplying by this undoes multiplying by MULTIPLIER (in 32-bit arithmetic).
const INVERSE_MULTIPLIER = 3115528533;

const PANEL_NUMBERS = 4; // digits showing on the code panel at the start, each 0 to 9
const CODES = 4; // codes to enter, each 0000 to 9999
const POSSIBLE_CODES = 10000;

// The first panel number is the 87th roll after the seed, so 86 rolls happen before it.
const ROLLS_BEFORE_PANEL = 86;

// Math.imul is 32-bit multiplication. ">>> 0" keeps the result as a positive 32-bit number.

function nextState(state) {
  return (Math.imul(state, MULTIPLIER) + INCREMENT) >>> 0;
}

function previousState(state) {
  return Math.imul(state - INCREMENT, INVERSE_MULTIPLIER) >>> 0;
}

// Turns a state into a whole number from 0 up to (but not including) `limit`.
// The game uses only the top 15 bits of the state, then scales them to the range it wants.
function rollFromState(state, limit) {
  const top15Bits = state >>> 17;
  return (top15Bits * limit) >>> 15;
}

// Works back from just before the first panel number to the seed the game started with.
function seedFromPanelState(stateBeforePanel) {
  let state = stateBeforePanel;
  for (let i = 0; i < ROLLS_BEFORE_PANEL; i++) state = previousState(state);
  return state;
}
