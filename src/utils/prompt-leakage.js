// Guardrail for issue #202: generation scaffolding showing up in what students
// see. The model writes a question with the course material, the learning
// objective, the Bloom level, its own instructions and a scratchwork field all
// in view, and none of that reaches the student — so a stem or feedback that
// says "according to the provided material", names the Bloom level, or calls
// an option a "distractor" is talking about something the student cannot see.
//
// Only applied to AI output (generation and auto-fix), never to text an
// instructor writes or imports.
//
// The patterns are deliberately narrow: a false positive costs a retry, and a
// question that keeps tripping one is dropped. Anything broader is left to the
// review step, which checks for the same thing with judgement. A phrase that
// the course material or the objective itself uses (a pedagogy course teaching
// Bloom's taxonomy, say) is the subject matter, not a leak, and is let through.

const LEAKAGE_PATTERNS = [
  {
    label: 'a reference to the source material',
    pattern: /\b(?:the|this|that) (?:provided|supplied|source|accompanying) (?:course )?(?:materials?|text|passage|excerpts?|documents?|content|context)\b/gi,
  },
  { label: 'a reference to the course material', pattern: /\b(?:the|this|that) course materials?\b/gi },
  { label: 'a reference to the learning objective', pattern: /\b(?:granular |meta )?learning objectives?\b/gi },
  { label: "a reference to Bloom's taxonomy", pattern: /\bBloom(?:['’]s\b|\s+(?:taxonomy|level)\b)/gi },
  { label: 'the question numbering from the instructions', pattern: /\bquestion \d+ of \d+\b/gi },
  { label: 'a reference to the generation working', pattern: /\b(?:scratch ?work|self-check)\b/gi },
  { label: 'question-writing jargon', pattern: /\bdistractors?\b/gi },
  { label: 'the response format from the instructions', pattern: /\bvalid JSON object\b/gi },
  // Field names from the response schema. Case-sensitive: these are camelCase
  // identifiers, never prose.
  {
    label: 'a response field name',
    pattern: /\b(?:correctAnswers?|acceptableAnswers|openEndedSampleAnswer|openEndedGradingCriteria|calculationFormula|calculationVariables|topicTitle)\b/g,
  },
];

const squash = (text) => String(text || '').toLowerCase().replace(/\s+/g, ' ');

/**
 * Every field of a normalized generated question that a student sees, as
 * [fieldName, text] pairs.
 */
function studentFacingFields(question) {
  const fields = [];
  const add = (name, value) => {
    if (typeof value === 'string' && value.trim()) fields.push([name, value]);
  };
  add('topicTitle', question.topicTitle);
  add('question', question.question);
  if (question.stem !== question.question) add('stem', question.stem);
  add('explanation', question.explanation);
  add('openEndedSampleAnswer', question.openEndedSampleAnswer);
  add('openEndedGradingCriteria', question.openEndedGradingCriteria);
  if (question.questionType === 'fill-in-the-blank') {
    add('correctAnswer', question.correctAnswer);
    (question.acceptableAnswers || []).forEach((answer, i) => add(`acceptableAnswers[${i}]`, answer));
  }
  if (question.options && typeof question.options === 'object') {
    for (const [key, option] of Object.entries(question.options)) {
      add(`option ${key}`, option?.text);
      add(`option ${key} feedback`, option?.feedback);
    }
  }
  return fields;
}

/**
 * The first piece of generation scaffolding found in a question's
 * student-facing text, or null. `allowedText` is the material and objective
 * text the question was written from; a phrase that appears there is allowed.
 */
function findPromptLeakage(question, { allowedText = '' } = {}) {
  const allowed = squash(allowedText);
  for (const [field, text] of studentFacingFields(question)) {
    for (const { label, pattern } of LEAKAGE_PATTERNS) {
      for (const match of text.matchAll(pattern)) {
        if (allowed && allowed.includes(squash(match[0]))) continue;
        return { field, match: match[0], label };
      }
    }
  }
  return null;
}

/**
 * Throws when a question's student-facing text leaks generation scaffolding.
 * The message goes back to the model on retry, so it says what to change.
 */
function assertNoPromptLeakage(question, options) {
  const leak = findPromptLeakage(question, options);
  if (!leak) return;
  throw new Error(
    `The ${leak.field} contains ${leak.label} ("${leak.match}"). Students see only the question, its options, `
    + 'feedback and explanation — never the course material, the learning objective, the Bloom level, the '
    + 'question-writing terms or these instructions. Rewrite that text so it stands on its own without referring to them.'
  );
}

module.exports = { LEAKAGE_PATTERNS, studentFacingFields, findPromptLeakage, assertNoPromptLeakage };
