// Behaviour snapshot for every course role x permission key (issue #80).
//
// Each `gate` below reproduces exactly what a request has to pass today for
// that key: the role the route or its mount requires (requireRole in
// server.js and routes/*), then hasStaffAccessInCourse, then whatever the
// handler checks. The expected table records who is allowed. The unified
// resolver in utils/course-permissions.js must give the same answer for every
// cell, so later phases can move call sites onto it without changing who can
// do what.
//
// The one cell marked CHANGED differs from the code before the unified
// resolver: TAs are no longer caught by the co-instructor map (an owner
// switching a page off for co-instructors used to switch it off for every TA
// too).

jest.mock('../../src/services/database', () => ({ connect: jest.fn() }));
jest.mock('../../src/services/user-course', () => ({
  getUserCourseMembership: jest.fn(),
  isUserInCourse: jest.fn(),
}));
jest.mock('../../src/services/user', () => ({ getUserById: jest.fn() }));
jest.mock('../../src/services/course', () => ({ getCourseById: jest.fn() }));
jest.mock('../../src/services/settings', () => ({ getSettings: jest.fn() }));

const { getUserCourseMembership, isUserInCourse } = require('../../src/services/user-course');
const { getUserById } = require('../../src/services/user');
const { getCourseById } = require('../../src/services/course');
const settingsService = require('../../src/services/settings');
const { isFaculty, hasMinimumRole, ROLES } = require('../../src/utils/auth');
const { hasStaffAccessInCourse } = require('../../src/utils/course-access');
const { hasCoInstructorPermission, isCourseManager } = require('../../src/utils/co-instructor-permissions');
const { hasTaPermission } = require('../../src/utils/ta-permissions');
const { hasCoursePermission, getCoursePermissions } = require('../../src/utils/course-permissions');

const COURSE_ID = 'course-1';

// --- Scenarios -------------------------------------------------------------

const people = {
  admin: { _id: 'admin-1', puid: 'admin-1', affiliation: ['staff'] },
  owner: { _id: 'owner-1', puid: 'owner-1', affiliation: ['faculty'] },
  instructor: { _id: 'prof-2', puid: 'prof-2', affiliation: ['faculty'] },
  staff: { _id: 'staff-1', puid: 'staff-1', affiliation: ['staff'] },
  ta: { _id: 'ta-1', puid: 'ta-1', affiliation: ['student', 'staff'], staffViaTaPromotion: true },
  student: { _id: 'stu-1', puid: 'stu-1', affiliation: ['student'] },
  outsider: { _id: 'prof-9', puid: 'prof-9', affiliation: ['faculty'] },
};

// Memberships in COURSE_ID. The outsider is a faculty member of another course.
const memberships = {
  'owner-1': {},
  'prof-2': {},
  'staff-1': {},
  'ta-1': { courseRole: 'ta' },
  'stu-1': {},
};

const DB_USERS = {
  'staff-1': { _id: 'staff-1', affiliation: ['staff'] },
  'ta-1': { _id: 'ta-1', affiliation: ['student', 'staff'], staffViaTaPromotion: true },
};

let coInstructorPermissions;
let taPermissions;

beforeEach(() => {
  process.env.APP_ADMINISTRATOR = 'admin-1';
  coInstructorPermissions = {};
  taPermissions = undefined;
  getCourseById.mockImplementation(async () => ({ _id: COURSE_ID, owner: 'owner-1' }));
  settingsService.getSettings.mockImplementation(async () => ({ coInstructorPermissions }));
  getUserCourseMembership.mockImplementation(async (userId) => {
    const m = memberships[String(userId)];
    if (!m) return null;
    const doc = { userId, courseId: COURSE_ID, ...m };
    if (doc.courseRole === 'ta' && taPermissions) doc.taPermissions = taPermissions;
    return doc;
  });
  isUserInCourse.mockImplementation(async (userId) => !!memberships[String(userId)]);
  getUserById.mockImplementation(async (userId) => DB_USERS[String(userId)] || null);
});

afterAll(() => {
  delete process.env.APP_ADMINISTRATOR;
});

// --- What the controllers check today, per key ----------------------------

const both = (key) => async (user) =>
  (await hasCoInstructorPermission(user, COURSE_ID, key)) && (await hasTaPermission(user, COURSE_ID, key));
const taOnly = (key) => async (user) => hasTaPermission(user, COURSE_ID, key);
const coOnly = (key) => async (user) => hasCoInstructorPermission(user, COURSE_ID, key);
const facultyOnly = async (user) => isFaculty(user);
const managerOnly = async (user) => isCourseManager(user, COURSE_ID);
const pass = async () => true;
const all = (...gates) => async (user) => {
  for (const gate of gates) if (!(await gate(user))) return false;
  return true;
};
// requireRole on the route or its mount.
const route = (minRole) => async (user) => hasMinimumRole(user, minRole);
const STAFF_ROUTE = route(ROLES.STAFF);
const FACULTY_ROUTE = route(ROLES.FACULTY);

const GATES = {
  // /api/material, /api/objective, /api/question, /api/rag-llm (STAFF mounts)
  courseMaterials: all(STAFF_ROUTE, both('courseMaterials')),
  questionGeneration: all(STAFF_ROUTE, both('questionGeneration')),
  questionBank: all(STAFF_ROUTE, both('questionBank')),
  // PUT /api/courses/:id/settings (STAFF route)
  settings: all(STAFF_ROUTE, both('settings')),
  // Pages gated by the TA map only (quiz.js, users.js)
  dashboard: taOnly('dashboard'),
  quizzes: taOnly('quizzes'),
  quizScores: all(STAFF_ROUTE, taOnly('quizScores')),
  questionFlags: all(STAFF_ROUTE, taOnly('questionFlags')),
  users: all(STAFF_ROUTE, taOnly('users')),
  mySections: taOnly('mySections'),
  // POST/PUT/DELETE /api/quiz and quiz questions (FACULTY routes)
  createQuiz: all(FACULTY_ROUTE, coOnly('createQuiz')),
  // PUT /api/quiz/:id/student/:userId/grade (FACULTY route)
  gradeAttempts: all(FACULTY_ROUTE, taOnly('quizScores')),
  // /api/quiz/course/:id/grade-export (FACULTY route, then section ownership)
  gradeExport: all(FACULTY_ROUTE, pass),
  // Quiz schedules and the bulk shift (FACULTY routes)
  shiftDeadlines: FACULTY_ROUTE,
  // isFaculty after the staff check (question.js, objective.js, courses.js, users.js)
  approveQuestions: facultyOnly,
  deleteQuestions: facultyOnly,
  manageRoster: facultyOnly,
  manageTaRoles: facultyOnly,
  manageSections: facultyOnly,
  enrollmentCode: facultyOnly,
  accessLog: facultyOnly,
  // /api/analytics (FACULTY mount, and isFaculty again in the handler)
  analytics: all(FACULTY_ROUTE, facultyOnly),
  // isCourseManager (settings.js owner-only fields, courses.js archive, users.js)
  editGenerationSettings: managerOnly,
  managePermissions: managerOnly,
  removeInstructors: managerOnly,
  archiveCourse: managerOnly,
};

const todayAllows = async (person, key) =>
  (await hasStaffAccessInCourse(people[person], COURSE_ID)) && (await GATES[key](people[person]));

// --- Expected: who is allowed, with every stored map at its default ---------

const STAFF_ACCESS = ['admin', 'owner', 'instructor', 'staff', 'ta'];
const EVERY_STAFF_ROLE = STAFF_ACCESS;
const NOT_TA = ['admin', 'owner', 'instructor', 'staff'];
const INSTRUCTORS = ['admin', 'owner', 'instructor'];
const MANAGERS = ['admin', 'owner'];

const EXPECTED = {
  courseMaterials: EVERY_STAFF_ROLE,
  questionGeneration: EVERY_STAFF_ROLE,
  questionBank: EVERY_STAFF_ROLE,
  dashboard: EVERY_STAFF_ROLE,
  settings: NOT_TA,
  quizzes: NOT_TA,
  quizScores: NOT_TA,
  questionFlags: NOT_TA,
  users: NOT_TA,
  mySections: NOT_TA,
  createQuiz: INSTRUCTORS,
  gradeAttempts: INSTRUCTORS,
  gradeExport: INSTRUCTORS,
  approveQuestions: INSTRUCTORS,
  deleteQuestions: INSTRUCTORS,
  shiftDeadlines: INSTRUCTORS,
  analytics: INSTRUCTORS,
  manageRoster: INSTRUCTORS,
  manageTaRoles: INSTRUCTORS,
  manageSections: INSTRUCTORS,
  enrollmentCode: INSTRUCTORS,
  accessLog: INSTRUCTORS,
  editGenerationSettings: MANAGERS,
  managePermissions: MANAGERS,
  removeInstructors: MANAGERS,
  archiveCourse: MANAGERS,
};

const PEOPLE = Object.keys(people);
const cells = Object.entries(EXPECTED).flatMap(([key, allowed]) =>
  PEOPLE.map((person) => [key, person, allowed.includes(person)])
);

describe('staff access', () => {
  it.each(PEOPLE)('%s', async (person) => {
    await expect(hasStaffAccessInCourse(people[person], COURSE_ID)).resolves.toBe(
      STAFF_ACCESS.includes(person)
    );
  });
});

describe('every gate, with default permissions', () => {
  it('covers every key in the table', () => {
    expect(Object.keys(GATES).sort()).toEqual(Object.keys(EXPECTED).sort());
  });

  it.each(cells)('%s for %s → %s', async (key, person, allowed) => {
    await expect(todayAllows(person, key)).resolves.toBe(allowed);
  });
});

describe('the unified resolver gives the same answer as every gate', () => {
  it.each(cells)('%s for %s → %s', async (key, person, allowed) => {
    await expect(hasCoursePermission(people[person], COURSE_ID, key)).resolves.toBe(allowed);
  });

  it.each(PEOPLE)('getCoursePermissions agrees cell by cell for %s', async (person) => {
    const { permissions } = await getCoursePermissions(people[person], COURSE_ID);
    for (const [key, allowed] of Object.entries(EXPECTED)) {
      expect([key, permissions[key]]).toEqual([key, allowed.includes(person)]);
    }
  });
});

describe('stored maps', () => {
  it('the co-instructor map restricts instructors and staff, never the owner or admin', async () => {
    coInstructorPermissions = { courseMaterials: false, createQuiz: false, settings: false };
    for (const key of ['courseMaterials', 'createQuiz', 'settings']) {
      expect(await todayAllows('instructor', key)).toBe(false);
      expect(await todayAllows('staff', key)).toBe(false);
      expect(await todayAllows('owner', key)).toBe(true);
      expect(await todayAllows('admin', key)).toBe(true);
    }
    expect(await todayAllows('instructor', 'questionBank')).toBe(true);
  });

  // CHANGED: the co-instructor map used to apply to TAs as well.
  it('the co-instructor map does not restrict TAs', async () => {
    coInstructorPermissions = { courseMaterials: false, questionBank: false };
    expect(await todayAllows('ta', 'courseMaterials')).toBe(true);
    expect(await todayAllows('ta', 'questionBank')).toBe(true);
  });

  it('a TA map switches pages off for that TA only', async () => {
    taPermissions = { questionBank: false };
    expect(await todayAllows('ta', 'questionBank')).toBe(false);
    expect(await todayAllows('ta', 'courseMaterials')).toBe(true);
    expect(await todayAllows('instructor', 'questionBank')).toBe(true);
  });

  it('a TA map cannot switch on a page TAs are never given', async () => {
    taPermissions = { quizScores: true, settings: true, createQuiz: true };
    expect(await todayAllows('ta', 'quizScores')).toBe(false);
    expect(await todayAllows('ta', 'settings')).toBe(false);
    expect(await todayAllows('ta', 'createQuiz')).toBe(false);
  });
});
