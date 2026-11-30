// Editing a course's quizzes takes staff access in that course. An instructor
// role in some other course is not enough: a faculty member who does not
// belong to the course is refused, and a co-instructor the owner has limited
// is refused too.

jest.mock('../../src/services/database', () => ({ connect: jest.fn() }));
// Loading the quiz controller would otherwise start the LLM client.
jest.mock('../../src/services/answer-grading', () => ({}));
jest.mock('../../src/services/quiz', () => ({
  getQuizById: jest.fn(),
  updateQuiz: jest.fn(),
  deleteQuiz: jest.fn(),
}));
jest.mock('../../src/services/user-course', () => ({
  ...jest.requireActual('../../src/services/user-course'),
  getUserCourseMembership: jest.fn(),
  isUserInCourse: jest.fn(),
}));
jest.mock('../../src/utils/auth', () => ({
  ...jest.requireActual('../../src/utils/auth'),
  isFaculty: jest.fn().mockResolvedValue(true),
  isStaff: jest.fn().mockResolvedValue(true),
  isAppAdministrator: jest.fn().mockResolvedValue(false),
}));
jest.mock('../../src/utils/co-instructor-permissions', () => ({
  ...jest.requireActual('../../src/utils/co-instructor-permissions'),
  assertCoInstructorPermission: jest.fn().mockResolvedValue(true),
}));

const quizService = require('../../src/services/quiz');
const { getUserCourseMembership } = require('../../src/services/user-course');
const { isAppAdministrator } = require('../../src/utils/auth');
const { assertCoInstructorPermission } = require('../../src/utils/co-instructor-permissions');
const { updateQuizHandler, deleteQuizHandler } = require('../../src/controllers/quiz');

const COURSE_ID = 'course-1';
const QUIZ_ID = 'quiz-1';

function mockRes() {
  const res = {};
  res.status = jest.fn(() => res);
  res.json = jest.fn(() => res);
  return res;
}

const update = (res) =>
  updateQuizHandler(
    { params: { quizId: QUIZ_ID }, body: { name: 'Renamed' }, user: { _id: 'faculty-1' } },
    res
  );
const remove = (res) =>
  deleteQuizHandler({ params: { quizId: QUIZ_ID }, user: { _id: 'faculty-1' } }, res);

describe.each([
  ['update', update, 'updateQuiz'],
  ['delete', remove, 'deleteQuiz'],
])('quiz %s course access', (_label, call, serviceFn) => {
  beforeEach(() => {
    jest.clearAllMocks();
    isAppAdministrator.mockResolvedValue(false);
    assertCoInstructorPermission.mockResolvedValue(true);
    quizService.getQuizById.mockResolvedValue({ _id: QUIZ_ID, courseId: COURSE_ID });
    quizService.updateQuiz.mockResolvedValue({ matchedCount: 1 });
    quizService.deleteQuiz.mockResolvedValue({ deletedCount: 1 });
  });

  it('refuses a faculty member who is not in the course', async () => {
    getUserCourseMembership.mockResolvedValue(null);
    const res = mockRes();

    await call(res);

    expect(res.status).toHaveBeenCalledWith(403);
    expect(quizService[serviceFn]).not.toHaveBeenCalled();
  });

  it('allows a faculty member of the course', async () => {
    getUserCourseMembership.mockResolvedValue({ courseRole: 'instructor' });
    const res = mockRes();

    await call(res);

    expect(res.status).not.toHaveBeenCalled();
    expect(quizService[serviceFn]).toHaveBeenCalled();
  });

  it('allows an app administrator outside the course', async () => {
    isAppAdministrator.mockResolvedValue(true);
    getUserCourseMembership.mockResolvedValue(null);
    const res = mockRes();

    await call(res);

    expect(quizService[serviceFn]).toHaveBeenCalled();
  });

  it('refuses a co-instructor without the create-quiz permission', async () => {
    getUserCourseMembership.mockResolvedValue({ courseRole: 'instructor' });
    assertCoInstructorPermission.mockImplementation(async (_req, res) => {
      res.status(403).json({ error: 'denied' });
      return false;
    });
    const res = mockRes();

    await call(res);

    expect(assertCoInstructorPermission).toHaveBeenCalled();
    expect(quizService[serviceFn]).not.toHaveBeenCalled();
  });
});
