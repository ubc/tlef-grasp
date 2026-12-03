// Temporary parity test for the swap onto @ubc/genai-toolkit-questions, rung 3.
//
// The oracle is the code this swap replaces, copied verbatim from main at
// 5f34180: gradeMultipleAnswer from src/utils/mc-options.js, and the lines of
// the answer check in src/controllers/quiz.js that grade fill-in-the-blank and
// multiple choice. answerKeysOf, correctAnswerKey and optionAt stay in GRASP, so
// old and new both call the real ones. About 5,000 seeded inputs per function go
// through old and new, and they must agree exactly: the same result with its
// keys in the same order, or the same thrown error. The one allowed difference
// is the toolkit's decision 9, below. All text is fabricated.
//
// The next swap PR that merges deletes this file (for rungs 1 to 3, rung 4's).

const fs = require('fs');
const path = require('path');
const { gradeMultipleAnswer } = require('../../src/utils/mc-options');
const { gradeMultipleChoice, matchFillInTheBlank } = require('../../src/utils/question-toolkit');
const {
  MC_OPTION_KEYS,
  optionAt,
  correctAnswerKey,
  answerKeysOf,
} = require('../../src/utils/mc-options');

const INPUTS = 5000;

// ---- Oracle: copied verbatim from 5f34180 ---------------------------------------

const Oracle = (() => {
// Grade one multiple-answer check, all-or-nothing. A wrong check may tell the
// student which of the options they ticked are wrong and whether they left a
// correct one unticked, but never which one.
function gradeMultipleAnswer(correctAnswer, selected) {
  const correctKeys = answerKeysOf(correctAnswer);
  const selectedKeys = answerKeysOf(selected);
  const wrongKeys = selectedKeys.filter((key) => !correctKeys.includes(key));
  const missedCorrect = correctKeys.some((key) => !selectedKeys.includes(key));
  return {
    isCorrect: correctKeys.length > 0 && wrongKeys.length === 0 && !missedCorrect,
    correctKeys,
    selectedKeys,
    wrongKeys,
    missedCorrect,
  };
}

// From the fill-in-the-blank branch of the answer check. The route's model
// fallback runs when `!isCorrect && given && normalizedAcceptable.length > 0`,
// which is what gradable reports.
function matchFillInTheBlank(question, answerText) {
      // Always grade against canonical correctAnswer plus any acceptableAnswers.
      // Previously, a non-empty acceptableAnswers array replaced correctAnswer entirely,
      // so typing the canonical answer could incorrectly mark wrong.
      const normalizeFib = (s) =>
        String(s)
          .normalize("NFKC")
          .trim()
          .toLowerCase()
          .replace(/\s+/g, " ");
      const given = normalizeFib(answerText);
      const trimmedCanonical =
        question.correctAnswer != null ? String(question.correctAnswer).trim() : "";
      const variants = new Set();
      if (trimmedCanonical) variants.add(trimmedCanonical);
      if (Array.isArray(question.acceptableAnswers)) {
        for (const a of question.acceptableAnswers) {
          if (a == null) continue;
          const t = String(a).trim();
          if (t) variants.add(t);
        }
      }
      const normalizedAcceptable = [...variants].map((a) => normalizeFib(a)).filter(Boolean);
      let isCorrect = normalizedAcceptable.length > 0 && normalizedAcceptable.some((a) => a === given);
      return { matched: isCorrect, gradable: Boolean(given && normalizedAcceptable.length > 0) };
}

// From the multiple-choice branch of the answer check, after the route's guard.
function gradeMultipleChoice(options, correctAnswer, selectedKey) {
    const question = { options, correctAnswer };
    const correctAnswerLetter = correctAnswerKey(question.correctAnswer);

    const isCorrect = selectedKey === correctAnswerLetter;
    return isCorrect;
}

return { gradeMultipleAnswer, matchFillInTheBlank, gradeMultipleChoice };
})();

// The route's guard before multiple choice is graded, unchanged by the swap.
// Returns the selected key, or null where the route answers 400.
function routeAcceptedKey(options, selectedIndex) {
  if (selectedIndex === undefined || selectedIndex === null) return null;
  const selectedKey = MC_OPTION_KEYS[selectedIndex];
  const selectedOptionObj = selectedKey ? optionAt(options, selectedKey) : undefined;
  if (!selectedKey || selectedOptionObj === undefined || selectedOptionObj === null) return null;
  return selectedKey;
}

const CONTROLLER_SOURCE = fs.readFileSync(
  path.join(__dirname, '../../src/controllers/quiz.js'),
  'utf8'
);

// ---- Seeded inputs --------------------------------------------------------------

function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeRandom(seed) {
  const next = mulberry32(seed);
  return {
    int: (min, max) => min + Math.floor(next() * (max - min + 1)),
    chance: (probability) => next() < probability,
    pick: (list) => list[Math.floor(next() * list.length)],
  };
}

const UNPRINTABLE = JSON.parse('{"toString":1}');
const LETTERS = MC_OPTION_KEYS;

// -- Multiple answer: what correctAnswer and selectedAnswer can hold when stored.

const ANSWER_JUNK = [
  undefined,
  null,
  '',
  '  ',
  ',',
  ' , ,',
  0,
  -1,
  1.5,
  7,
  8,
  NaN,
  true,
  false,
  {},
  [],
  [null],
  [undefined],
  [[]],
  [{}],
  ['A', null],
  'Z',
  'I',
  'AB',
  'length',
  '__proto__',
  UNPRINTABLE,
  [UNPRINTABLE],
];

function answerLetter(r) {
  const letter = r.pick(LETTERS);
  switch (r.int(0, 4)) {
    case 0:
      return letter.toLowerCase();
    case 1:
      return ` ${letter} `;
    case 2:
      return r.pick(['Z', 'I', 'J', '', ' ', 'a b']);
    default:
      return letter;
  }
}

function storedAnswer(r) {
  switch (r.int(0, 6)) {
    case 0:
      return answerLetter(r);
    case 1:
      return Array.from({ length: r.int(1, 4) }, () => answerLetter(r)).join(r.pick([',', ', ', ' ,']));
    case 2:
      return Array.from({ length: r.int(0, 9) }, () => r.int(-1, 9));
    case 3:
      return r.int(-1, 9);
    case 4:
      return r.pick(ANSWER_JUNK);
    default: {
      // A list, with repeats now and then.
      const list = Array.from({ length: r.int(0, 8) }, () =>
        r.chance(0.85) ? answerLetter(r) : r.pick([r.int(0, 9), r.pick(ANSWER_JUNK)])
      );
      if (list.length > 0 && r.chance(0.3)) list.push(r.pick(list));
      return list;
    }
  }
}

// A selection that is often exactly right, so every outcome is reached.
function multipleAnswerArgs(r) {
  const correct = storedAnswer(r);
  if (r.chance(0.35)) {
    let keys;
    try {
      keys = answerKeysOf(correct);
    } catch {
      return [correct, storedAnswer(r)];
    }
    return [correct, r.chance(0.5) ? keys : keys.map((key) => key.toLowerCase())];
  }
  return [correct, storedAnswer(r)];
}

// -- Multiple choice: both stored option forms, every correctAnswer form, and
// any index a JSON body can hold.

const OPTION_VALUES = [
  { text: 'An option', feedback: 'Why not' },
  { text: 'Text only' },
  'A bare option',
  '',
  0,
  false,
  {},
  null,
];

function storedOptions(r) {
  const count = r.int(0, 10);
  if (r.chance(0.25)) {
    // Very old rows keep options in an array.
    return Array.from({ length: count }, () =>
      r.chance(0.85) ? r.pick(OPTION_VALUES) : r.pick([null, undefined])
    );
  }
  const options = {};
  LETTERS.slice(0, Math.min(count, LETTERS.length)).forEach((key) => {
    if (r.chance(0.92)) options[key] = r.pick(OPTION_VALUES);
  });
  // '8' and '' are what the indexes 'length' and '__proto__' look up.
  if (r.chance(0.25)) {
    options[r.pick(['a', 'Z', 'I', '8', '', 'length'])] = { text: 'A stray key', feedback: 'Why not' };
  }
  return options;
}

const CORRECT_ANSWER_JUNK = [
  undefined,
  null,
  '',
  '  ',
  true,
  false,
  {},
  [],
  ['A'],
  NaN,
  -1,
  1.5,
  8,
  99,
  'Z',
  'AB',
  'length',
  UNPRINTABLE,
];

function storedCorrectAnswer(r) {
  switch (r.int(0, 4)) {
    case 0:
      return r.int(0, 7);
    case 1:
      return r.pick(CORRECT_ANSWER_JUNK);
    default:
      return answerLetter(r);
  }
}

const INDEX_JUNK = [
  -1,
  1.5,
  NaN,
  true,
  false,
  '',
  '1.0',
  ' 1',
  'A',
  'length',
  'toString',
  'constructor',
  '__proto__',
  [],
  [0],
  [1],
  {},
];

function selectedIndex(r) {
  switch (r.int(0, 7)) {
    case 0:
      return String(r.int(0, 9));
    case 1:
      return r.pick(INDEX_JUNK);
    case 2:
      return r.pick(['length', '__proto__']);
    default:
      return r.int(0, 9);
  }
}

// -- Fill-in-the-blank: anything a JSON body or stored row can hold.

// Text that Unicode folding, case and whitespace bring together, and text they
// don't: compatibility forms, ligatures, decomposed accents, a lone combining
// mark, dotted I, sharp s, odd spaces, zero-width characters and lone surrogates.
const TEXT_PIECES = [
  'mitochondria',
  'ATP synthase',
  'H2O',
  'H₂O',
  'x²',
  'ﬁsh',
  'fish',
  'café',
  'café',
  'Ｆｕｌｌ ｗｉｄｔｈ',
  'Full width',
  '①',
  '1',
  'İstanbul',
  'istanbul',
  'Straße',
  'STRASSE',
  '¨',
  ' ́',
  '́',
  '​',
  '﻿',
  ' ',
  '　',
  '\t',
  '\n',
  '   ',
  '\ud800',
  '\udc00',
  '😀',
  'Ⅻ',
  'ǅ',
  'K', // Kelvin sign
  'Å', // Angstrom sign
  'ﾊﾟ',
  // NFKC gives capitals here, so folding must come before lower-casing.
  '℃',
  '™',
  'ℌ',
  '㎒',
  '',
];

// What a student might type for a piece, equal to it once folded.
const FOLDED_EQUIVALENTS = [
  ['℃', '°c'],
  ['™', 'tm'],
  ['ℌ', 'h'],
  ['㎒', 'mhz'],
  ['Ⅻ', 'xii'],
  ['①', '1'],
  ['H₂O', 'h2o'],
  ['x²', 'X2'],
  ['ﬁsh', 'FISH'],
  ['K', 'k'], // Kelvin sign
  ['Å', 'å'], // Angstrom sign
  ['ﾊﾟ', 'パ'],
];

const SPACES = [' ', '  ', '\t', '\n', ' ', '　', ' ', '﻿', '\r\n'];

function anyText(r) {
  return Array.from({ length: r.int(0, 3) }, () =>
    r.chance(0.3) ? r.pick(SPACES) : r.pick(TEXT_PIECES)
  ).join('');
}

const FIB_JUNK = [null, undefined, 0, 7, -1.5, true, false, {}, [], ['a'], ['a', 'b'], [[]], 'null'];

function fibValue(r) {
  if (r.chance(0.04)) return UNPRINTABLE;
  if (r.chance(0.12)) return r.pick(FIB_JUNK);
  return anyText(r);
}

const toFullWidth = (text) =>
  text.replace(/[!-~]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) + 0xfee0));

// An answer typed from an accepted one, folded the ways a student might type it.
function typedFrom(r, accepted) {
  let text = typeof accepted === 'string' ? accepted : String(accepted);
  switch (r.int(0, 7)) {
    case 0:
      text = text.toUpperCase();
      break;
    case 6:
      FOLDED_EQUIVALENTS.forEach(([piece, typed]) => {
        text = text.split(piece).join(typed);
      });
      break;
    case 1:
      text = `${r.pick(SPACES)}${text}${r.pick(SPACES)}`;
      break;
    case 2:
      text = text.replace(/ /g, () => r.pick(SPACES));
      break;
    case 3:
      text = toFullWidth(text);
      break;
    case 4:
      text = text.normalize('NFD');
      break;
    case 5:
      text = text.replace(/fi/g, 'ﬁ');
      break;
    default:
      break;
  }
  return text;
}

function fillInTheBlankArgs(r) {
  const question = { correctAnswer: fibValue(r) };
  const shape = r.int(0, 9);
  if (shape === 0) {
    question.acceptableAnswers = r.pick([null, 'mitochondria', 7, {}, true, UNPRINTABLE]);
  } else if (shape !== 1) {
    question.acceptableAnswers = Array.from({ length: r.int(0, 4) }, () => fibValue(r));
  }

  // The route answers 400 for a missing answer, so it never gets this far.
  let answerText;
  const others = Array.isArray(question.acceptableAnswers) ? question.acceptableAnswers : [];
  const accepted = [question.correctAnswer, ...others].filter(
    (value) => typeof value === 'string' || typeof value === 'number'
  );
  if (accepted.length > 0 && r.chance(0.55)) {
    answerText = typedFrom(r, r.pick(accepted));
  } else {
    do {
      answerText = fibValue(r);
    } while (answerText === undefined || answerText === null);
  }
  return [question, answerText];
}

// ---- Comparison -----------------------------------------------------------------

// Every key in its order, and arrays told apart from objects.
function exact(value) {
  if (value === undefined) return '<undefined>';
  if (Object.is(value, -0)) return '<-0>';
  if (typeof value === 'number' && !Number.isFinite(value)) return `<${value}>`;
  if (value === null || typeof value !== 'object') return value;
  const entries = Object.keys(value).map((key) => [key, exact(value[key])]);
  return Array.isArray(value) ? ['array', entries] : ['object', entries];
}

function outcomeOf(fn, args) {
  try {
    return { returned: exact(fn(...args)) };
  } catch (error) {
    return { threw: [error.constructor.name, error.message] };
  }
}

// The toolkit's decision 9 (0.3.0-rc.2): matchTextAnswer reads a value String()
// can't read, such as {"toString":1}, as blank, where the old lines threw a
// TypeError and the answer check answered 500. Where the old code threw for one,
// the new code must give what the old code gave with that value read as blank.
// Every other input must agree exactly.
//
// What that means for the answer check, checked through the route against
// main: an unreadable correctAnswer still answers 500, on the line that builds
// canonical. An unreadable entry in acceptableAnswers is skipped and the rest
// are graded, where main answered 500. An unreadable answerText still answers
// 500 when the attempt is recorded; in practice it is graded wrong with no model
// fallback, where main answered 500.
function threwOnUnreadable(outcome) {
  return (
    outcome.threw?.[0] === 'TypeError' &&
    outcome.threw[1] === 'Cannot convert object to primitive value'
  );
}

function blankIfUnreadable(value) {
  try {
    String(value);
    return value;
  } catch {
    return '';
  }
}

function fibArgsReadAsBlank([question, answerText]) {
  const blanked = { ...question, correctAnswer: blankIfUnreadable(question.correctAnswer) };
  if (Array.isArray(question.acceptableAnswers)) {
    blanked.acceptableAnswers = question.acceptableAnswers.map(blankIfUnreadable);
  }
  return [blanked, blankIfUnreadable(answerText)];
}

function compare(oldFn, newFn, inputs, { readAsBlank } = {}) {
  const mismatches = [];
  const reached = {};
  inputs.forEach((args) => {
    let before = outcomeOf(oldFn, args);
    let label = before.threw ? 'threw' : JSON.stringify(before.returned);
    if (readAsBlank && threwOnUnreadable(before)) {
      before = outcomeOf(oldFn, readAsBlank(args));
      label = 'readAsBlank';
    }
    reached[label] = (reached[label] || 0) + 1;
    const after = outcomeOf(newFn, args);
    if (JSON.stringify(before) !== JSON.stringify(after)) {
      mismatches.push({ args: exact(args), before, after });
    }
  });
  return { mismatches, reached };
}

// Enough of each outcome that the agreement isn't an accident of the generator.
const MIN_REACHED = 10;

describe('swap parity, rung 3: the toolkit grades answers as GRASP did', () => {
  test('the answer check grades through the adapter', () => {
    expect(CONTROLLER_SOURCE).toContain('matchFillInTheBlank(question, answerText)');
    expect(CONTROLLER_SOURCE).toContain(
      'gradeMultipleChoice(question.options, question.correctAnswer, selectedKey)'
    );
    expect(CONTROLLER_SOURCE).not.toContain('normalizeFib');
    expect(CONTROLLER_SOURCE).not.toContain('selectedKey === correctAnswerLetter');
  });

  test('gradeMultipleAnswer', () => {
    const r = makeRandom(0x0badf00d);
    const inputs = Array.from({ length: INPUTS }, () => multipleAnswerArgs(r));
    const { mismatches, reached } = compare(Oracle.gradeMultipleAnswer, gradeMultipleAnswer, inputs);

    expect(mismatches.slice(0, 5)).toEqual([]);
    const graded = (isCorrect) =>
      Object.entries(reached)
        .filter(([label]) => label !== 'threw' && label.includes(`"isCorrect",${isCorrect}`))
        .reduce((sum, [, count]) => sum + count, 0);
    expect(graded(true)).toBeGreaterThan(500);
    expect(graded(false)).toBeGreaterThan(500);
    // answerKeysOf throws on an unreadable letter, before and after the swap.
    expect(reached.threw).toBeGreaterThan(MIN_REACHED);
    // A wrong option ticked and a correct one missed, both in one check.
    const wrongAndMissed = Object.entries(reached).filter(
      ([label]) =>
        label.includes('"missedCorrect",true') && !label.includes('"wrongKeys",["array",[]]')
    );
    expect(wrongAndMissed.reduce((sum, [, count]) => sum + count, 0)).toBeGreaterThan(MIN_REACHED);
  });

  test('gradeMultipleChoice, for every index the route accepts', () => {
    const r = makeRandom(0xc0ffee11);
    const inputs = [];
    let refused = 0;
    while (inputs.length < INPUTS) {
      const options = storedOptions(r);
      const key = routeAcceptedKey(options, selectedIndex(r));
      if (key === null) {
        refused += 1;
        continue;
      }
      inputs.push([options, storedCorrectAnswer(r), key]);
    }
    const { mismatches, reached } = compare(Oracle.gradeMultipleChoice, gradeMultipleChoice, inputs);

    expect(mismatches.slice(0, 5)).toEqual([]);
    expect(reached.true).toBeGreaterThan(500);
    expect(reached.false).toBeGreaterThan(500);
    expect(reached.threw).toBeUndefined();
    expect(refused).toBeGreaterThan(500);
    // Both stored forms, and keys the route lets through that aren't letters.
    expect(inputs.filter(([options]) => Array.isArray(options)).length).toBeGreaterThan(500);
    expect(inputs.filter(([, , key]) => typeof key !== 'string').length).toBeGreaterThan(MIN_REACHED);
  });

  test('matchFillInTheBlank', () => {
    const r = makeRandom(0x5eed1e55);
    const inputs = Array.from({ length: INPUTS }, () => fillInTheBlankArgs(r));
    const { mismatches, reached } = compare(Oracle.matchFillInTheBlank, matchFillInTheBlank, inputs, {
      readAsBlank: fibArgsReadAsBlank,
    });

    expect(mismatches.slice(0, 5)).toEqual([]);
    const label = (matched, gradable) => JSON.stringify(exact({ matched, gradable }));
    expect(reached[label(true, true)]).toBeGreaterThan(500);
    expect(reached[label(false, true)]).toBeGreaterThan(500);
    expect(reached[label(false, false)]).toBeGreaterThan(200);
    expect(reached[label(true, false)]).toBeUndefined();
    expect(reached.readAsBlank).toBeGreaterThan(MIN_REACHED);
    expect(reached.threw).toBeUndefined();
    // Matches that only Unicode folding finds: the typed text differs once trimmed
    // and lower-cased, but not once NFKC-folded too.
    const foldedOnly = inputs.filter(([question, answerText]) => {
      if (typeof answerText !== 'string') return false;
      const plain = (s) => String(s).trim().toLowerCase().replace(/\s+/g, ' ');
      const others = Array.isArray(question.acceptableAnswers) ? question.acceptableAnswers : [];
      const accepted = [question.correctAnswer, ...others].filter((value) => typeof value === 'string');
      return (
        matchFillInTheBlank(question, answerText).matched &&
        !accepted.some((value) => value.trim() && plain(value) === plain(answerText))
      );
    });
    expect(foldedOnly.length).toBeGreaterThan(MIN_REACHED);
  });
});
