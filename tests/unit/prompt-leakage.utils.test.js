// Issue #202: generation scaffolding (the material, the objective, the Bloom
// level, the instructions) must not show up in what students see.
const { findPromptLeakage, assertNoPromptLeakage, studentFacingFields } = require('../../src/utils/prompt-leakage');

const mc = (overrides = {}) => ({
  questionType: 'multiple-choice',
  question: 'What powers active transport across the membrane?',
  options: {
    A: { text: 'ATP hydrolysis', feedback: '' },
    B: { text: 'Osmosis', feedback: 'Osmosis moves water, not solutes against a gradient.' },
  },
  correctAnswer: 'A',
  explanation: 'Pumps use energy released by ATP hydrolysis.',
  ...overrides,
});

describe('findPromptLeakage', () => {
  it('passes a clean question', () => {
    expect(findPromptLeakage(mc())).toBeNull();
  });

  it.each([
    ['question', 'According to the provided material, what powers active transport?'],
    ['question', 'Which statement in the course material describes active transport?'],
    ['explanation', 'This tests the learning objective on membrane transport.'],
    ['explanation', "At Bloom's Apply level, students must use the concept."],
    ['explanation', 'Self-check: the answer is A.'],
    ['question', 'QUESTION 2 OF 4. What powers active transport?'],
    ['explanation', 'The correctAnswer is A because pumps use ATP.'],
  ])('flags scaffolding in %s: %s', (field, text) => {
    const leak = findPromptLeakage(mc({ [field]: text }));
    expect(leak).not.toBeNull();
    expect(leak.field).toBe(field);
  });

  it('checks option text and feedback', () => {
    const question = mc({
      options: {
        A: { text: 'ATP hydrolysis', feedback: '' },
        B: { text: 'Osmosis', feedback: 'This distractor confuses water movement with solute pumping.' },
      },
    });
    expect(findPromptLeakage(question)).toMatchObject({ field: 'option B feedback', match: 'distractor' });
  });

  it('checks the open-ended sample answer and rubric', () => {
    const question = {
      questionType: 'open-ended',
      question: 'Explain how pumps move ions.',
      stem: 'Explain how pumps move ions.',
      openEndedSampleAnswer: 'Pumps use ATP.',
      openEndedGradingCriteria: '1. Meets the granular learning objective.',
      explanation: '',
    };
    expect(findPromptLeakage(question)).toMatchObject({ field: 'openEndedGradingCriteria' });
  });

  it('checks fill-in-the-blank answers but not a multiple-choice answer letter', () => {
    const fib = {
      questionType: 'fill-in-the-blank',
      question: 'Pumps are powered by _________.',
      correctAnswer: 'ATP',
      acceptableAnswers: ['ATP', 'the course material'],
      explanation: '',
    };
    expect(findPromptLeakage(fib)).toMatchObject({ field: 'acceptableAnswers[1]' });
    expect(studentFacingFields(mc()).map(([name]) => name)).not.toContain('correctAnswer');
  });

  it('lets through a phrase the material itself uses', () => {
    const question = mc({ question: "Which level of Bloom's taxonomy involves judging a design?" });
    expect(findPromptLeakage(question)).not.toBeNull();
    expect(findPromptLeakage(question, { allowedText: "Bloom's   Taxonomy orders six levels" })).toBeNull();
  });

  it("does not mistake an algal bloom for Bloom's taxonomy", () => {
    expect(findPromptLeakage(mc({ question: 'What triggers an algal bloom in a lake?' }))).toBeNull();
  });
});

describe('assertNoPromptLeakage', () => {
  it('throws a message the model can act on', () => {
    expect(() => assertNoPromptLeakage(mc({ explanation: 'As the provided passage states, pumps use ATP.' })))
      .toThrow(/explanation contains a reference to the source material \("the provided passage"\).*Rewrite/);
  });

  it('returns quietly for a clean question', () => {
    expect(() => assertNoPromptLeakage(mc())).not.toThrow();
  });
});
