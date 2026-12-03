jest.mock('../../src/utils/course-permissions', () =>
  require('../fixtures/course-permissions-mock').create());
const coursePermissions = require('../fixtures/course-permissions-mock');
// LLM grading paths of POST /api/quiz/:quizId/question/:questionId/check
// (issue #45): open-ended answers are judged by the LLM with graceful
// degradation to manual grading, and fill-in-the-blank answers get an LLM
// rescue fallback that never downgrades an exact match. A wrong multiple-choice,
// multiple-answer or calculation answer never carries the correct one back to
// the student (issue #128) — those can be retried — while fill-in-the-blank is
// answered once and shows it straight away.

const express = require('express');
const request = require('supertest');

jest.mock('../../src/services/quiz', () => ({
  getQuizById: jest.fn(),
  saveStudentPerformance: jest.fn(),
  hasCompletedQuiz: jest.fn(),
  gradeAttempt: jest.fn(),
  recordStudentGradeReview: jest.fn(),
}));

jest.mock('../../src/services/question', () => ({
  getQuestion: jest.fn(),
}));

jest.mock('../../src/services/answer-grading', () => ({
  gradeOpenEndedAnswer: jest.fn(),
  gradeFillInTheBlankAnswer: jest.fn(),
}));

jest.mock('../../src/services/quiz-session', () => ({
  getSession: jest.fn(),
  isExpired: jest.fn(),
}));

// Who may answer, and which questions (issue #168). The grading tests below
// run as a student who may open the quiz and was served the question.
jest.mock('../../src/services/student-quiz-access', () => ({
  resolveStudentQuizAccess: jest.fn(),
}));
jest.mock('../../src/services/student-quiz-delivery', () => ({
  canAnswerQuestion: jest.fn(),
}));

jest.mock('../../src/middleware/auth', () => ({
  requireRole: () => (_req, _res, next) => next(),
  requirePageRole: () => (_req, _res, next) => next(),
}));

// The grade/override and attempt-detail handlers are course-scoped: staff access,
// the quizScores TA capability, and the section scoping the scores table uses.
jest.mock('../../src/utils/course-access', () => ({
  hasStaffAccessInCourse: jest.fn().mockResolvedValue(true),
}));
jest.mock('../../src/utils/ta-permissions', () => ({
}));
jest.mock('../../src/services/course-section', () => ({
  getSectionsForViewer: jest.fn().mockResolvedValue({ seeAll: true, sections: [] }),
  getUserCourseSections: jest.fn().mockResolvedValue([]),
  getCourseSections: jest.fn().mockResolvedValue([]),
  getSectionsOwnedByUser: jest.fn().mockResolvedValue([]),
}));

const quizService = require('../../src/services/quiz');
const { getQuestion } = require('../../src/services/question');
const answerGrading = require('../../src/services/answer-grading');
const quizSessionService = require('../../src/services/quiz-session');
const { resolveStudentQuizAccess } = require('../../src/services/student-quiz-access');
const { canAnswerQuestion } = require('../../src/services/student-quiz-delivery');
const courseAccess = require('../../src/utils/course-access');
const sectionService = require('../../src/services/course-section');
const CalculationQuestion = require('../../src/models/questions/CalculationQuestion');
const quizRouter = require('../../src/routes/quiz');

function buildApp(user = { _id: 'user-1' }) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = user;
    next();
  });
  app.use('/api/quiz', quizRouter);
  return app;
}

const checkUrl = '/api/quiz/quiz-1/question/question-1/check';

const openEndedQuestion = {
  _id: 'question-1',
  questionType: 'open-ended',
  question: 'Explain photosynthesis.',
  openEndedSampleAnswer: 'Light reactions produce ATP; the Calvin cycle fixes CO2.',
  openEndedGradingCriteria: 'Mentions light reactions; mentions carbon fixation.',
  learningObjectiveId: 'lo-1',
  bloom: 'Understand',
};

const fibQuestion = {
  _id: 'question-1',
  questionType: 'fill-in-the-blank',
  question: 'The powerhouse of the cell is _________.',
  correctAnswer: 'mitochondrion',
  acceptableAnswers: ['mitochondrion', 'mitochondria'],
  learningObjectiveId: 'lo-1',
  bloom: 'Remember',
};

const mcqQuestion = {
  _id: 'question-1',
  questionType: 'multiple-choice',
  question: 'Which organelle produces most of the cell\'s ATP?',
  options: {
    A: { text: 'Chloroplast', feedback: 'Chloroplasts photosynthesize.' },
    B: { text: 'Mitochondrion', feedback: 'Correct — cellular respiration.' },
    C: { text: 'Ribosome', feedback: 'Ribosomes build proteins.' },
    D: { text: 'Nucleus', feedback: 'The nucleus stores DNA.' },
  },
  correctAnswer: 'B',
  learningObjectiveId: 'lo-1',
  bloom: 'Remember',
};

const fiveOptionQuestion = {
  _id: 'question-5',
  questionType: 'multiple-choice',
  question: 'Which of these is a noble gas?',
  options: {
    A: { text: 'Oxygen', feedback: 'Oxygen is reactive.' },
    B: { text: 'Nitrogen', feedback: 'Nitrogen forms N2 but is not noble.' },
    C: { text: 'Hydrogen', feedback: 'Hydrogen is reactive.' },
    D: { text: 'Chlorine', feedback: 'Chlorine is a halogen.' },
    E: { text: 'Argon', feedback: 'Correct — group 18.' },
  },
  correctAnswer: 'E',
  learningObjectiveId: 'lo-1',
  bloom: 'Remember',
};

// Select all that apply: A and C are correct, B and D are not.
const maQuestion = {
  _id: 'question-1',
  questionType: 'multiple-answer',
  title: 'Which of these are noble gases?',
  stem: 'Which of these are noble gases?',
  options: {
    A: { text: 'Neon', feedback: '' },
    B: { text: 'Nitrogen', feedback: 'Nitrogen is in group 15.' },
    C: { text: 'Argon', feedback: 'Argon is in group 18.' },
    D: { text: 'Chlorine', feedback: 'Chlorine is a halogen.' },
  },
  correctAnswer: ['A', 'C'],
  learningObjectiveId: 'lo-1',
  bloom: 'Remember',
};

describe('POST /api/quiz/:quizId/question/:questionId/check', () => {
  let consoleErrorSpy;

  beforeAll(() => {
    consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterAll(() => {
    consoleErrorSpy.mockRestore();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    quizService.getQuizById.mockResolvedValue({ _id: 'quiz-1', courseId: 'course-1' });
    quizService.saveStudentPerformance.mockResolvedValue({});
    // Default: the graded attempt is not complete, so practice is not honored.
    quizService.hasCompletedQuiz.mockResolvedValue(false);
    quizSessionService.getSession.mockResolvedValue(null);
    quizSessionService.isExpired.mockReturnValue(false);
    resolveStudentQuizAccess.mockResolvedValue({ success: true, scheduledExpiresAt: null });
    canAnswerQuestion.mockResolvedValue(true);
  });

  describe('open-ended questions', () => {
    it('grades with the LLM judge and records the verdict on the attempt', async () => {
      getQuestion.mockResolvedValue(openEndedQuestion);
      answerGrading.gradeOpenEndedAnswer.mockResolvedValue({
        pass: true,
        overallFeedback: 'You covered both key concepts.',
        criteria: [
          { criterion: 'Light reactions', met: true, comment: 'Covered.' },
        ],
      });

      const res = await request(buildApp())
        .post(checkUrl)
        .send({ answerText: 'Plants convert light to chemical energy.' });

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        success: true,
        isCorrect: true,
        autoGraded: true,
        openEnded: true,
        feedback: 'You covered both key concepts.',
        criteria: [
          { criterion: 'Light reactions', met: true, comment: 'Covered.' },
        ],
        sampleAnswer: openEndedQuestion.openEndedSampleAnswer,
      });

      expect(answerGrading.gradeOpenEndedAnswer).toHaveBeenCalledWith({
        courseId: 'course-1',
        question: openEndedQuestion.question,
        studentAnswer: 'Plants convert light to chemical energy.',
        sampleAnswer: openEndedQuestion.openEndedSampleAnswer,
        gradingCriteria: openEndedQuestion.openEndedGradingCriteria,
      });
      expect(quizService.saveStudentPerformance).toHaveBeenCalledWith(
        expect.objectContaining({
          isCorrect: true,
          aiGraded: true,
          aiCriteria: [
            { criterion: 'Light reactions', met: true, comment: 'Covered.' },
          ],
          feedbackText: 'You covered both key concepts.',
        })
      );
    });

    it('returns a failing verdict when the judge does not pass the answer', async () => {
      getQuestion.mockResolvedValue(openEndedQuestion);
      answerGrading.gradeOpenEndedAnswer.mockResolvedValue({
        pass: false,
        overallFeedback: 'You did not mention carbon fixation.',
        criteria: [],
      });

      const res = await request(buildApp())
        .post(checkUrl)
        .send({ answerText: 'Something about light.' });

      expect(res.status).toBe(200);
      expect(res.body.isCorrect).toBe(false);
      expect(res.body.autoGraded).toBe(true);
      expect(quizService.saveStudentPerformance).toHaveBeenCalledWith(
        expect.objectContaining({ isCorrect: false, aiGraded: true })
      );
    });

    it('degrades to manual grading when the LLM judge fails', async () => {
      getQuestion.mockResolvedValue(openEndedQuestion);
      answerGrading.gradeOpenEndedAnswer.mockRejectedValue(new Error('provider down'));

      const res = await request(buildApp())
        .post(checkUrl)
        .send({ answerText: 'Some answer.' });

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        success: true,
        isCorrect: null,
        autoGraded: false,
        openEnded: true,
        sampleAnswer: openEndedQuestion.openEndedSampleAnswer,
      });
      expect(quizService.saveStudentPerformance).toHaveBeenCalledWith(
        expect.objectContaining({ isCorrect: null, aiGraded: false })
      );
    });

    it('rejects when the question is missing a sample answer', async () => {
      getQuestion.mockResolvedValue({ ...openEndedQuestion, openEndedSampleAnswer: '' });

      const res = await request(buildApp())
        .post(checkUrl)
        .send({ answerText: 'Some answer.' });

      expect(res.status).toBe(500);
      expect(answerGrading.gradeOpenEndedAnswer).not.toHaveBeenCalled();
    });

    it('rejects empty answers', async () => {
      getQuestion.mockResolvedValue(openEndedQuestion);

      const res = await request(buildApp()).post(checkUrl).send({ answerText: '   ' });

      expect(res.status).toBe(400);
      expect(answerGrading.gradeOpenEndedAnswer).not.toHaveBeenCalled();
    });
  });

  describe('who may answer which question (issue #168)', () => {
    it('refuses someone who cannot open the quiz, before grading anything', async () => {
      resolveStudentQuizAccess.mockResolvedValue({
        success: false,
        status: 403,
        message: 'This quiz is not available for your section.',
      });
      getQuestion.mockResolvedValue(openEndedQuestion);

      const res = await request(buildApp())
        .post(checkUrl)
        .send({ answerText: 'Light and carbon fixation.' });

      expect(res.status).toBe(403);
      expect(res.body.error).toBe('This quiz is not available for your section.');
      expect(resolveStudentQuizAccess).toHaveBeenCalledWith(
        { _id: 'quiz-1', courseId: 'course-1' },
        { _id: 'user-1' }
      );
      expect(getQuestion).not.toHaveBeenCalled();
      expect(answerGrading.gradeOpenEndedAnswer).not.toHaveBeenCalled();
      expect(quizService.saveStudentPerformance).not.toHaveBeenCalled();
    });

    it('refuses a question the attempt did not serve, and records nothing', async () => {
      canAnswerQuestion.mockResolvedValue(false);
      getQuestion.mockResolvedValue(mcqQuestion);

      const res = await request(buildApp()).post(checkUrl).send({ selectedIndex: 0 });

      expect(res.status).toBe(403);
      expect(res.body.code).toBe('QUESTION_NOT_IN_ATTEMPT');
      expect(canAnswerQuestion).toHaveBeenCalledWith(
        { _id: 'quiz-1', courseId: 'course-1' },
        'user-1',
        'question-1',
        { practice: false }
      );
      expect(getQuestion).not.toHaveBeenCalled();
      expect(quizService.saveStudentPerformance).not.toHaveBeenCalled();
    });

    it('asks for the practice rules once the graded attempt is done', async () => {
      quizService.hasCompletedQuiz.mockResolvedValue(true);
      getQuestion.mockResolvedValue(mcqQuestion);

      const res = await request(buildApp())
        .post(checkUrl)
        .send({ selectedIndex: 0, practice: true });

      expect(res.status).toBe(200);
      expect(canAnswerQuestion).toHaveBeenCalledWith(
        expect.anything(),
        'user-1',
        'question-1',
        { practice: true }
      );
      expect(quizService.saveStudentPerformance).not.toHaveBeenCalled();
    });

    it('refuses an answer that names no quiz the server knows', async () => {
      quizService.getQuizById.mockResolvedValue(null);
      resolveStudentQuizAccess.mockResolvedValue({ success: false, status: 404, message: 'Quiz not found' });

      const res = await request(buildApp()).post(checkUrl).send({ selectedIndex: 0 });

      expect(res.status).toBe(404);
      expect(canAnswerQuestion).not.toHaveBeenCalled();
      expect(getQuestion).not.toHaveBeenCalled();
    });
  });

  it('refuses answers after the server-side quiz deadline', async () => {
    quizSessionService.getSession.mockResolvedValue({
      expiresAt: new Date(Date.now() - 1_000),
    });
    quizSessionService.isExpired.mockReturnValue(true);

    const res = await request(buildApp())
      .post(checkUrl)
      .send({ answerText: 'Too late' });

    expect(res.status).toBe(409);
    expect(res.body.code).toBe('QUIZ_TIME_EXPIRED');
    expect(getQuestion).not.toHaveBeenCalled();
  });

  describe('fill-in-the-blank questions', () => {
    it('does not call the LLM when the answer matches exactly', async () => {
      getQuestion.mockResolvedValue(fibQuestion);

      const res = await request(buildApp())
        .post(checkUrl)
        .send({ answerText: '  Mitochondria ' });

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        isCorrect: true,
        feedback: 'Correct.',
        aiGraded: false,
        correctAnswer: 'mitochondrion',
        correctOptionText: 'mitochondrion',
      });
      expect(answerGrading.gradeFillInTheBlankAnswer).not.toHaveBeenCalled();
    });

    it('rescues an equivalent answer via the LLM fallback', async () => {
      getQuestion.mockResolvedValue(fibQuestion);
      answerGrading.gradeFillInTheBlankAnswer.mockResolvedValue({
        correct: true,
        feedback: 'Your longer phrasing names the same organelle.',
      });

      const res = await request(buildApp())
        .post(checkUrl)
        .send({ answerText: 'the mitochondria of the cell' });

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        isCorrect: true,
        aiGraded: true,
        feedback: 'Your longer phrasing names the same organelle.',
        correctAnswer: 'mitochondrion',
      });
      expect(answerGrading.gradeFillInTheBlankAnswer).toHaveBeenCalledWith({
        courseId: 'course-1',
        question: fibQuestion.question,
        studentAnswer: 'the mitochondria of the cell',
        correctAnswer: 'mitochondrion',
        acceptableAnswers: fibQuestion.acceptableAnswers,
      });
      expect(quizService.saveStudentPerformance).toHaveBeenCalledWith(
        expect.objectContaining({
          isCorrect: true,
          aiGraded: true,
          feedbackText: 'Your longer phrasing names the same organelle.',
        })
      );
    });

    it('keeps the answer incorrect when the LLM does not rescue it', async () => {
      getQuestion.mockResolvedValue(fibQuestion);
      answerGrading.gradeFillInTheBlankAnswer.mockResolvedValue({
        correct: false,
        feedback: 'You named a different organelle.',
      });

      const res = await request(buildApp())
        .post(checkUrl)
        .send({ answerText: 'chloroplast' });

      expect(res.status).toBe(200);
      // Answered once, so the accepted answer is shown straight away.
      expect(res.body).toMatchObject({
        isCorrect: false,
        aiGraded: true,
        feedback: 'You named a different organelle.',
        correctAnswer: null,
        correctOptionText: 'mitochondrion',
      });
    });

    it('keeps the exact-match verdict when the LLM fallback fails', async () => {
      getQuestion.mockResolvedValue(fibQuestion);
      answerGrading.gradeFillInTheBlankAnswer.mockRejectedValue(new Error('provider down'));

      const res = await request(buildApp())
        .post(checkUrl)
        .send({ answerText: 'chloroplast' });

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        isCorrect: false,
        aiGraded: false,
        feedback: '',
        correctAnswer: null,
        correctOptionText: 'mitochondrion',
      });
      expect(quizService.saveStudentPerformance).toHaveBeenCalledWith(
        expect.objectContaining({ isCorrect: false, aiGraded: false, feedbackText: null })
      );
    });

    it('does not call the LLM for an empty answer', async () => {
      getQuestion.mockResolvedValue(fibQuestion);

      const res = await request(buildApp()).post(checkUrl).send({ answerText: '' });

      expect(res.status).toBe(200);
      expect(res.body.isCorrect).toBe(false);
      expect(answerGrading.gradeFillInTheBlankAnswer).not.toHaveBeenCalled();
    });
  });

  describe('multiple-choice questions', () => {
    // Issue #144: a question may have more than four options, and the index
    // must name one the question actually has.
    it('grades a fifth option', async () => {
      getQuestion.mockResolvedValue(fiveOptionQuestion);

      const res = await request(buildApp())
        .post(checkUrl)
        .send({ selectedIndex: 4 });

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        success: true,
        isCorrect: true,
        correctAnswer: 'E',
        correctOptionText: 'Argon',
      });
      expect(quizService.saveStudentPerformance).toHaveBeenCalledWith(
        expect.objectContaining({ selectedAnswer: 'E', correctAnswer: 'E' })
      );
    });

    it('rejects an index past the options the question has', async () => {
      getQuestion.mockResolvedValue(mcqQuestion);

      const res = await request(buildApp())
        .post(checkUrl)
        .send({ selectedIndex: 4 });

      expect(res.status).toBe(400);
      expect(quizService.saveStudentPerformance).not.toHaveBeenCalled();
    });

    it('withholds the correct answer on a wrong selection but still records it', async () => {
      getQuestion.mockResolvedValue(mcqQuestion);

      const res = await request(buildApp())
        .post(checkUrl)
        .send({ selectedIndex: 0 });

      expect(res.status).toBe(200);
      // Only the picked option's own feedback — nothing that names option B.
      expect(res.body).toEqual({
        success: true,
        isCorrect: false,
        feedback: 'Chloroplasts photosynthesize.',
        correctAnswer: null,
        correctOptionText: null,
      });
      expect(quizService.saveStudentPerformance).toHaveBeenCalledWith(
        expect.objectContaining({
          isCorrect: false,
          selectedAnswer: 'A',
          correctAnswer: 'B',
          correctOptionText: 'Mitochondrion',
        })
      );
    });

    it('returns the correct answer fields on a right selection', async () => {
      getQuestion.mockResolvedValue(mcqQuestion);

      const res = await request(buildApp())
        .post(checkUrl)
        .send({ selectedIndex: 1 });

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        success: true,
        isCorrect: true,
        feedback: 'Correct — cellular respiration.',
        correctAnswer: 'B',
        correctOptionText: 'Mitochondrion',
      });
    });

    it('grades a retry on its own answer once the first answer is recorded', async () => {
      // saveStudentPerformance keeps the first answer (first-answer-wins) and
      // hands back that stored attempt; the retry's verdict is still its own.
      getQuestion.mockResolvedValue(mcqQuestion);
      quizService.saveStudentPerformance.mockResolvedValue({
        isCorrect: false,
        selectedAnswer: 'A',
      });

      const res = await request(buildApp())
        .post(checkUrl)
        .send({ selectedIndex: 1 });

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        isCorrect: true,
        correctAnswer: 'B',
        correctOptionText: 'Mitochondrion',
      });
    });

    it('rejects a missing selectedIndex', async () => {
      getQuestion.mockResolvedValue(mcqQuestion);

      const res = await request(buildApp()).post(checkUrl).send({});

      expect(res.status).toBe(400);
      expect(quizService.saveStudentPerformance).not.toHaveBeenCalled();
    });
  });

  describe('multiple-answer questions', () => {
    // All-or-nothing on the exact set. A wrong check names only the wrong
    // options the student ticked and says whether a correct one was left
    // unticked; the correct set comes back only once found.
    it('marks the exact set correct, in any order, and records the letters', async () => {
      getQuestion.mockResolvedValue(maQuestion);

      const res = await request(buildApp())
        .post(checkUrl)
        .send({ selectedIndexes: [2, 0] });

      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        success: true,
        isCorrect: true,
        // The ticked options' feedback, as multiple choice shows the picked
        // option's; A has none.
        feedback: 'C: Argon is in group 18.',
        optionFeedback: [{ key: 'C', feedback: 'Argon is in group 18.' }],
        wrongKeys: [],
        missedCorrect: false,
        correctAnswer: ['A', 'C'],
        correctOptionText: null,
      });
      expect(quizService.saveStudentPerformance).toHaveBeenCalledWith(
        expect.objectContaining({
          questionType: 'multiple-answer',
          isCorrect: true,
          selectedAnswer: ['A', 'C'],
          correctAnswer: ['A', 'C'],
        })
      );
    });

    it('names only the wrong options ticked, and says a correct one was missed', async () => {
      getQuestion.mockResolvedValue(maQuestion);

      // A is right, B is wrong, and C was left unticked.
      const res = await request(buildApp())
        .post(checkUrl)
        .send({ selectedIndexes: [0, 1] });

      expect(res.status).toBe(200);
      // Nothing that names C, the option the student missed.
      expect(res.body).toEqual({
        success: true,
        isCorrect: false,
        feedback: 'B: Nitrogen is in group 15.',
        optionFeedback: [{ key: 'B', feedback: 'Nitrogen is in group 15.' }],
        wrongKeys: ['B'],
        missedCorrect: true,
        correctAnswer: null,
        correctOptionText: null,
      });
      expect(quizService.saveStudentPerformance).toHaveBeenCalledWith(
        expect.objectContaining({
          isCorrect: false,
          selectedAnswer: ['A', 'B'],
          correctAnswer: ['A', 'C'],
          feedbackText: 'B: Nitrogen is in group 15.',
        })
      );
    });

    it('marks a set of correct options that misses one wrong, without naming it', async () => {
      getQuestion.mockResolvedValue(maQuestion);

      const res = await request(buildApp())
        .post(checkUrl)
        .send({ selectedIndexes: [0] });

      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        success: true,
        isCorrect: false,
        feedback: '',
        optionFeedback: [],
        wrongKeys: [],
        missedCorrect: true,
        correctAnswer: null,
        correctOptionText: null,
      });
    });

    it('gives no credit for ticking every option', async () => {
      getQuestion.mockResolvedValue(maQuestion);

      const res = await request(buildApp())
        .post(checkUrl)
        .send({ selectedIndexes: [0, 1, 2, 3] });

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        isCorrect: false,
        wrongKeys: ['B', 'D'],
        missedCorrect: false,
        correctAnswer: null,
      });
    });

    it('counts a repeated index once', async () => {
      getQuestion.mockResolvedValue(maQuestion);

      const res = await request(buildApp())
        .post(checkUrl)
        .send({ selectedIndexes: [0, 2, 2] });

      expect(res.status).toBe(200);
      expect(res.body.isCorrect).toBe(true);
    });

    it.each([
      ['no selection', {}],
      ['an empty selection', { selectedIndexes: [] }],
      ['a multiple-choice selection', { selectedIndex: 0 }],
      ['an index past the options the question has', { selectedIndexes: [0, 4] }],
      ['a letter instead of an index', { selectedIndexes: ['A'] }],
    ])('rejects %s', async (_label, body) => {
      getQuestion.mockResolvedValue(maQuestion);

      const res = await request(buildApp()).post(checkUrl).send(body);

      expect(res.status).toBe(400);
      expect(quizService.saveStudentPerformance).not.toHaveBeenCalled();
    });
  });

  describe('calculation questions', () => {
    const calcQuestion = {
      _id: 'question-1',
      questionType: 'calculation',
      stem: 'What is {x} + 1?',
      calculationFormula: 'x + 1',
      calculationVariables: [{ name: 'x', min: 1, max: 5, integerOnly: true }],
      calculationAnswerDecimals: 2,
      learningObjectiveId: 'lo-1',
      bloom: 'Apply',
    };
    // x = 3 in this attempt, so the expected answer is 4.
    const calculationToken = CalculationQuestion.signCalculationToken('question-1', { x: 3 });
    const expected = CalculationQuestion.formatAnswerForDisplay(4, 2);

    it('withholds the expected value on a wrong answer but still records it', async () => {
      getQuestion.mockResolvedValue(calcQuestion);

      const res = await request(buildApp())
        .post(checkUrl)
        .send({ answerText: '5', calculationToken });

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        isCorrect: false,
        correctAnswer: null,
        correctOptionText: null,
      });
      expect(quizService.saveStudentPerformance).toHaveBeenCalledWith(
        expect.objectContaining({ isCorrect: false, correctOptionText: expected })
      );
    });

    it('returns the expected value on a right answer', async () => {
      getQuestion.mockResolvedValue(calcQuestion);

      const res = await request(buildApp())
        .post(checkUrl)
        .send({ answerText: '4', calculationToken });

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        isCorrect: true,
        correctAnswer: expected,
        correctOptionText: expected,
      });
    });

    // Issue #145: text that is not a number is a typo, not a wrong answer.
    it('asks for a number instead of grading text, and records nothing', async () => {
      getQuestion.mockResolvedValue(calcQuestion);

      const res = await request(buildApp())
        .post(checkUrl)
        .send({ answerText: '4 moles', calculationToken });

      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({ success: false, code: 'NOT_A_NUMBER' });
      expect(res.body.error).toMatch(/1\.5e3/);
      expect(quizService.saveStudentPerformance).not.toHaveBeenCalled();
    });

    it('accepts scientific notation and thousands separators', async () => {
      getQuestion.mockResolvedValue({
        ...calcQuestion,
        stem: 'What is {x} times 500?',
        calculationFormula: 'x * 500',
      });
      for (const answerText of ['1500', '1,500', '1.5e3', '1.5 x 10^3', ' 1500 ']) {
        const res = await request(buildApp())
          .post(checkUrl)
          .send({ answerText, calculationToken });
        expect(res.status).toBe(200);
        expect(res.body.isCorrect).toBe(true);
      }
    });

    describe('fixed-answer questions (no variables)', () => {
      const fixedQuestion = {
        _id: 'question-1',
        questionType: 'calculation',
        stem: 'How many molecules are in two moles?',
        calculationFormula: '6.02e23 * 2',
        calculationVariables: [],
        calculationAnswerDecimals: 2,
        calculationTolerance: { mode: 'absolute', value: 1e22 },
        learningObjectiveId: 'lo-1',
        bloom: 'Apply',
      };
      // Every student shares one instance, so the token carries no values.
      const fixedToken = CalculationQuestion.signCalculationToken('question-1', {});

      it('grades within an absolute tolerance and shows the answer in scientific notation', async () => {
        getQuestion.mockResolvedValue(fixedQuestion);

        const right = await request(buildApp())
          .post(checkUrl)
          .send({ answerText: '1.21e24', calculationToken: fixedToken });
        expect(right.status).toBe(200);
        expect(right.body).toMatchObject({ isCorrect: true, correctAnswer: '1.2 × 10^24' });

        const wrong = await request(buildApp())
          .post(checkUrl)
          .send({ answerText: '1.3 x 10^24', calculationToken: fixedToken });
        expect(wrong.status).toBe(200);
        expect(wrong.body).toMatchObject({ isCorrect: false, correctAnswer: null });
      });

      it('grades a range on its bounds', async () => {
        getQuestion.mockResolvedValue({
          ...fixedQuestion,
          calculationFormula: '7.4',
          calculationTolerance: { mode: 'range', min: 7, max: 7.8 },
        });

        const inside = await request(buildApp())
          .post(checkUrl)
          .send({ answerText: '7.0', calculationToken: fixedToken });
        expect(inside.body).toMatchObject({ isCorrect: true, correctAnswer: '7.4' });

        const outside = await request(buildApp())
          .post(checkUrl)
          .send({ answerText: '6.9', calculationToken: fixedToken });
        expect(outside.body).toMatchObject({ isCorrect: false });
      });

      it('still honours the legacy percent field on older questions', async () => {
        getQuestion.mockResolvedValue({
          ...fixedQuestion,
          calculationFormula: '1500',
          calculationTolerance: undefined,
          calculationAnswerTolerancePercent: 2,
        });

        const res = await request(buildApp())
          .post(checkUrl)
          .send({ answerText: '1529', calculationToken: fixedToken });
        expect(res.body).toMatchObject({ isCorrect: true, correctAnswer: '1500' });
      });
    });
  });

  describe('practice mode (practice: true)', () => {
    beforeEach(() => {
      // Practice is only honored once the graded attempt is complete.
      quizService.hasCompletedQuiz.mockResolvedValue(true);
    });

    it('grades an MCQ answer but does not persist it', async () => {
      getQuestion.mockResolvedValue(mcqQuestion);

      const res = await request(buildApp())
        .post(checkUrl)
        .send({ selectedIndex: 0, practice: true });

      expect(res.status).toBe(200);
      // Same graded payload as a real attempt — practice hides the correct
      // answer too...
      expect(res.body).toMatchObject({
        success: true,
        isCorrect: false,
        correctAnswer: null,
        correctOptionText: null,
      });
      // ...but nothing is recorded toward the grade.
      expect(quizService.saveStudentPerformance).not.toHaveBeenCalled();
    });

    it('grades a multiple-answer check but does not persist it', async () => {
      getQuestion.mockResolvedValue(maQuestion);

      const res = await request(buildApp())
        .post(checkUrl)
        .send({ selectedIndexes: [1], practice: true });

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ isCorrect: false, wrongKeys: ['B'], correctAnswer: null });
      expect(quizService.saveStudentPerformance).not.toHaveBeenCalled();
    });

    it('grades a fill-in-the-blank answer without persisting it', async () => {
      getQuestion.mockResolvedValue(fibQuestion);

      const res = await request(buildApp())
        .post(checkUrl)
        .send({ answerText: 'chloroplast', practice: true });

      expect(res.status).toBe(200);
      expect(res.body.isCorrect).toBe(false);
      expect(quizService.saveStudentPerformance).not.toHaveBeenCalled();
    });

    it('is not blocked by an expired quiz deadline', async () => {
      quizSessionService.getSession.mockResolvedValue({
        expiresAt: new Date(Date.now() - 1_000),
      });
      quizSessionService.isExpired.mockReturnValue(true);
      getQuestion.mockResolvedValue(mcqQuestion);

      const res = await request(buildApp())
        .post(checkUrl)
        .send({ selectedIndex: 1, practice: true });

      // A real attempt would 409 here; practice grades normally.
      expect(res.status).toBe(200);
      expect(res.body.isCorrect).toBe(true);
      expect(quizService.saveStudentPerformance).not.toHaveBeenCalled();
    });
  });

  describe('practice flag during the graded attempt (no score yet)', () => {
    // Answer probing: sending practice: true before completing the graded
    // attempt must behave exactly like a real check — recorded and
    // deadline-bound — or a student could find the correct answer by trial
    // without committing to an attempt row (first-answer-wins would then let
    // them re-answer correctly for real).
    it('ignores the flag and records the attempt', async () => {
      quizService.hasCompletedQuiz.mockResolvedValue(false);
      getQuestion.mockResolvedValue(mcqQuestion);

      const res = await request(buildApp())
        .post(checkUrl)
        .send({ selectedIndex: 0, practice: true });

      expect(res.status).toBe(200);
      expect(quizService.hasCompletedQuiz).toHaveBeenCalledWith('user-1', 'quiz-1');
      expect(quizService.saveStudentPerformance).toHaveBeenCalledWith(
        expect.objectContaining({ isCorrect: false, selectedAnswer: 'A' })
      );
    });

    it('still enforces the quiz deadline', async () => {
      quizService.hasCompletedQuiz.mockResolvedValue(false);
      quizSessionService.getSession.mockResolvedValue({
        expiresAt: new Date(Date.now() - 1_000),
      });
      quizSessionService.isExpired.mockReturnValue(true);

      const res = await request(buildApp())
        .post(checkUrl)
        .send({ selectedIndex: 1, practice: true });

      expect(res.status).toBe(409);
      expect(res.body.code).toBe('QUIZ_TIME_EXPIRED');
      expect(quizService.saveStudentPerformance).not.toHaveBeenCalled();
    });
  });
});

describe('PUT /api/quiz/:quizId/student/:userId/grade', () => {
  let consoleErrorSpy;

  beforeAll(() => {
    consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterAll(() => {
    consoleErrorSpy.mockRestore();
  });

  beforeEach(() => {
    jest.clearAllMocks();
  });

  const gradeUrl = '/api/quiz/quiz-1/student/student-1/grade';

  // jest.clearAllMocks() above wipes the module-level defaults, so restore the
  // course-scoping happy path for each test.
  beforeEach(() => {
    quizService.getQuizById.mockResolvedValue({ _id: 'quiz-1', courseId: 'course-1' });
    courseAccess.hasStaffAccessInCourse.mockResolvedValue(true);
    sectionService.getSectionsForViewer.mockResolvedValue({ seeAll: true, sections: [] });
    sectionService.getUserCourseSections.mockResolvedValue([]);
  });

  it('applies an instructor grade/override', async () => {
    quizService.gradeAttempt.mockResolvedValue({
      score: 80,
      correctAnswers: 4,
      totalQuestions: 5,
    });

    const res = await request(buildApp())
      .put(gradeUrl)
      .send({ questionId: 'question-1', isCorrect: true });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      success: true,
      score: 80,
      correctAnswers: 4,
      totalQuestions: 5,
    });
    expect(quizService.gradeAttempt).toHaveBeenCalledWith(
      'student-1',
      'quiz-1',
      'question-1',
      true
    );
  });

  it('overrides an AI-graded fill-in-the-blank attempt via the same endpoint', async () => {
    quizService.gradeAttempt.mockResolvedValue({
      score: 60,
      correctAnswers: 3,
      totalQuestions: 5,
    });

    const res = await request(buildApp())
      .put(gradeUrl)
      .send({ questionId: 'fib-question-1', isCorrect: false });

    expect(res.status).toBe(200);
    expect(res.body.score).toBe(60);
    expect(quizService.gradeAttempt).toHaveBeenCalledWith(
      'student-1',
      'quiz-1',
      'fib-question-1',
      false
    );
  });

  // H7 regression: this handler previously had no course scoping at all — the
  // only gate was requireRole(FACULTY) — so any faculty user in the institution
  // could rewrite a grade in any course, and a co-instructor could regrade a
  // student in a colleague's section. The two read endpoints for the same
  // resource already checked all three of these.
  it('403s when the caller has no staff access in the quiz\u2019s course', async () => {
    courseAccess.hasStaffAccessInCourse.mockResolvedValue(false);
    coursePermissions.setRole(null);

    const res = await request(buildApp())
      .put(gradeUrl)
      .send({ questionId: 'question-1', isCorrect: true });

    expect(res.status).toBe(403);
    expect(quizService.gradeAttempt).not.toHaveBeenCalled();
  });

  it('403s when the student is outside the sections the caller owns', async () => {
    sectionService.getSectionsForViewer.mockResolvedValue({
      seeAll: false,
      sections: [{ sectionId: 'mine' }],
    });
    sectionService.getUserCourseSections.mockResolvedValue([{ sectionId: 'someone-elses' }]);

    const res = await request(buildApp())
      .put(gradeUrl)
      .send({ questionId: 'question-1', isCorrect: true });

    expect(res.status).toBe(403);
    expect(quizService.gradeAttempt).not.toHaveBeenCalled();
  });

  it('allows a non-owner instructor to grade a student in a section they own', async () => {
    sectionService.getSectionsForViewer.mockResolvedValue({
      seeAll: false,
      sections: [{ sectionId: 'mine' }],
    });
    sectionService.getUserCourseSections.mockResolvedValue([{ sectionId: 'mine' }]);
    quizService.gradeAttempt.mockResolvedValue({ score: 100, correctAnswers: 5, totalQuestions: 5 });

    const res = await request(buildApp())
      .put(gradeUrl)
      .send({ questionId: 'question-1', isCorrect: true });

    expect(res.status).toBe(200);
    expect(quizService.gradeAttempt).toHaveBeenCalled();
  });

  it('404s for an unknown quiz id', async () => {
    quizService.getQuizById.mockResolvedValue(null);

    const res = await request(buildApp())
      .put(gradeUrl)
      .send({ questionId: 'question-1', isCorrect: true });

    expect(res.status).toBe(404);
    expect(quizService.gradeAttempt).not.toHaveBeenCalled();
  });

  it('rejects a non-boolean isCorrect', async () => {
    const res = await request(buildApp())
      .put(gradeUrl)
      .send({ questionId: 'question-1', isCorrect: 'yes' });

    expect(res.status).toBe(400);
    expect(quizService.gradeAttempt).not.toHaveBeenCalled();
  });

  it('maps a missing/ineligible attempt to 404', async () => {
    quizService.gradeAttempt.mockRejectedValue(new Error('Attempt not found'));

    const res = await request(buildApp())
      .put(gradeUrl)
      .send({ questionId: 'mcq-question-1', isCorrect: true });

    expect(res.status).toBe(404);
  });

  it('maps an already-finalized grade to 409', async () => {
    quizService.gradeAttempt.mockRejectedValue(
      new Error('Attempt has already been graded')
    );

    const res = await request(buildApp())
      .put(gradeUrl)
      .send({ questionId: 'question-1', isCorrect: false });

    expect(res.status).toBe(409);
  });
});

// Student accept/deny of an AI grade (issue #76). userId comes from the
// session, never the URL, so a student can only mark their own answer.
describe('PUT /api/quiz/:quizId/question/:questionId/grade-review', () => {
  let consoleErrorSpy;

  beforeAll(() => {
    consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterAll(() => {
    consoleErrorSpy.mockRestore();
  });

  beforeEach(() => {
    jest.clearAllMocks();
  });

  const reviewUrl = '/api/quiz/quiz-1/question/oe-question-1/grade-review';

  it('records a denial against the authenticated student', async () => {
    quizService.recordStudentGradeReview.mockResolvedValue({ studentGradeReview: 'deny' });

    const res = await request(buildApp({ _id: 'student-1' }))
      .put(reviewUrl)
      .send({ review: 'deny' });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true, studentGradeReview: 'deny' });
    expect(quizService.recordStudentGradeReview).toHaveBeenCalledWith(
      'student-1',
      'quiz-1',
      'oe-question-1',
      'deny'
    );
  });

  it('records an acceptance', async () => {
    quizService.recordStudentGradeReview.mockResolvedValue({ studentGradeReview: 'accept' });

    const res = await request(buildApp({ _id: 'student-1' }))
      .put(reviewUrl)
      .send({ review: 'accept' });

    expect(res.status).toBe(200);
    expect(res.body.studentGradeReview).toBe('accept');
  });

  it('rejects an unknown review value without calling the service', async () => {
    const res = await request(buildApp({ _id: 'student-1' }))
      .put(reviewUrl)
      .send({ review: 'maybe' });

    expect(res.status).toBe(400);
    expect(quizService.recordStudentGradeReview).not.toHaveBeenCalled();
  });

  it('returns 401 when there is no authenticated user', async () => {
    const res = await request(buildApp(null))
      .put(reviewUrl)
      .send({ review: 'deny' });

    expect(res.status).toBe(401);
    expect(quizService.recordStudentGradeReview).not.toHaveBeenCalled();
  });

  it('maps a missing attempt to 404', async () => {
    quizService.recordStudentGradeReview.mockRejectedValue(new Error('Attempt not found'));

    const res = await request(buildApp({ _id: 'student-1' }))
      .put(reviewUrl)
      .send({ review: 'deny' });

    expect(res.status).toBe(404);
  });

  it('maps a non-AI-graded attempt to 400', async () => {
    quizService.recordStudentGradeReview.mockRejectedValue(
      new Error('Attempt is not AI-graded')
    );

    const res = await request(buildApp({ _id: 'student-1' }))
      .put(reviewUrl)
      .send({ review: 'deny' });

    expect(res.status).toBe(400);
  });

  it('maps a finalized grade to 409', async () => {
    quizService.recordStudentGradeReview.mockRejectedValue(
      new Error('Grade already finalized')
    );

    const res = await request(buildApp({ _id: 'student-1' }))
      .put(reviewUrl)
      .send({ review: 'deny' });

    expect(res.status).toBe(409);
  });
});
