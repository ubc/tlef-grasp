// Shared CSV cell rule for every export a spreadsheet will open.
//
// A cell starting with one of these characters is run as a formula by Excel,
// Sheets and LibreOffice, so it is prefixed with an apostrophe and stays plain
// text. Question text, option text and objective names can come from imports,
// LLM output or other course staff, so no exported text is trusted.

const FORMULA_START = /^[=+\-@\t\r]/;

function guardFormula(text) {
  return FORMULA_START.test(text) ? `'${text}` : text;
}

module.exports = { FORMULA_START, guardFormula };
