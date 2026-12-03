// Who may do what in a course, for every course role x permission key
// (issue #80). The expected table is the specification: the resolver in
// utils/course-permissions.js must give exactly this answer for every cell.
//
// Phase 1 (PR #240) wrote this table by replaying what every route and
// handler checked before the resolver existed (the route's requireRole, then
// the staff-role check, then the co-instructor and TA maps) and showed the
// resolver agreed cell for cell. The one intended difference: TAs are no
// longer restricted by the co-instructor map. Phase 2 moved every handler onto
// the resolver, so the table is now checked against it alone.

jest.mock('../../src/services/database', () => ({ connect: jest.fn() }));
jest.mock('../../src/services/user-course', () => ({
  getUserCourseMembership: jest.fn(),
}));
jest.mock('../../src/services/user', () => ({ getUserById: jest.fn() }));
jest.mock('../../src/services/course', () => ({ getCourseById: jest.fn() }));
jest.mock('../../src/services/settings', () => ({ getSettings: jest.fn() }));

const { getUserCourseMembership } = require('../../src/services/user-course');
const { getUserById } = require('../../src/services/user');
const { getCourseById } = require('../../src/services/course');
const settingsService = require('../../src/services/settings');
const {
  PERMISSION_KEYS,
  hasCoursePermission,
  getCoursePermissions,
  getCourseStaffRole,
} = require('../../src/utils/course-permissions');

// Whether the person holds any staff role in the course.
const hasStaffAccessInCourse = async (user, courseId) =>
  (await getCourseStaffRole(user, courseId)).role !== null;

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
  settingsService.getSettings.mockImplementation(async () => ({
    permissionDefaults: { instructor: coInstructorPermissions, staff: coInstructorPermissions },
  }));
  getUserCourseMembership.mockImplementation(async (userId) => {
    const m = memberships[String(userId)];
    if (!m) return null;
    const doc = { userId, courseId: COURSE_ID, ...m };
    if (doc.courseRole === 'ta' && taPermissions) doc.taPermissions = taPermissions;
    return doc;
  });
  getUserById.mockImplementation(async (userId) => DB_USERS[String(userId)] || null);
});

afterAll(() => {
  delete process.env.APP_ADMINISTRATOR;
});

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
  renameCourse: MANAGERS,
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

describe('the resolver, with default permissions', () => {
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

const allows = (person, key) => hasCoursePermission(people[person], COURSE_ID, key);

it('the table covers every key in the catalogue', () => {
  expect(Object.keys(EXPECTED).sort()).toEqual([...PERMISSION_KEYS].sort());
});

describe('stored maps', () => {
  it('the co-instructor map restricts instructors and staff, never the owner or admin', async () => {
    coInstructorPermissions = { courseMaterials: false, createQuiz: false, settings: false };
    for (const key of ['courseMaterials', 'createQuiz', 'settings']) {
      expect(await allows('instructor', key)).toBe(false);
      expect(await allows('staff', key)).toBe(false);
      expect(await allows('owner', key)).toBe(true);
      expect(await allows('admin', key)).toBe(true);
    }
    expect(await allows('instructor', 'questionBank')).toBe(true);
  });

  // Before the resolver, the co-instructor map applied to TAs as well.
  it('the co-instructor map does not restrict TAs', async () => {
    coInstructorPermissions = { courseMaterials: false, questionBank: false };
    expect(await allows('ta', 'courseMaterials')).toBe(true);
    expect(await allows('ta', 'questionBank')).toBe(true);
  });

  it('a TA map switches pages off for that TA only', async () => {
    taPermissions = { questionBank: false };
    expect(await allows('ta', 'questionBank')).toBe(false);
    expect(await allows('ta', 'courseMaterials')).toBe(true);
    expect(await allows('instructor', 'questionBank')).toBe(true);
  });

  it('a TA map cannot switch on a page TAs are never given', async () => {
    taPermissions = { quizScores: true, settings: true, createQuiz: true };
    expect(await allows('ta', 'quizScores')).toBe(false);
    expect(await allows('ta', 'settings')).toBe(false);
    expect(await allows('ta', 'createQuiz')).toBe(false);
  });
});
