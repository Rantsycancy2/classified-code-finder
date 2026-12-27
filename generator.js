// How Black Ops 4 makes its random numbers on Classified.
// Both the page (app.js) and the background search (search-worker.js) use this file.
//
// The game keeps one 32-bit number, called the "state" here. Every random roll changes the
// state in a fixed way and then reads the result from it. If you know the state at any moment,
// you know every roll that comes after it.

const MULTIPLIER = 214013;
const INCREMENT = 2531011;

const CODES = 4; // codes to enter, each 0000 to 9999
const POSSIBLE_CODES = 10000;

// In a real game, the seed is set when the map loads. 86 other rolls come first, then the four panel
// numbers, then the four codes straight after them.

// Math.imul is 32-bit multiplication. ">>> 0" keeps the result as a positive 32-bit number.

function nextState(state) {
  return (Math.imul(state, MULTIPLIER) + INCREMENT) >>> 0;
}

// Turns a state into a whole number from 0 up to (but not including) `limit`.
// The game uses only the top 15 bits of the state, then scales them to the range it wants.
function rollFromState(state, limit) {
  const top15Bits = state >>> 17;
  return (top15Bits * limit) >>> 15;
}
