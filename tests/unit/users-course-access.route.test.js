// GET /api/users/course/:courseId/access tells the client what the signed-in
// user can do in one course. It runs the real resolver, so `permissions` is
// exactly what the API checks: the client hides and shows from this map.

const express = require('express');
const request = require('supertest');

jest.mock('../../src/services/database', () => ({ connect: jest.fn() }));
jest.mock('../../src/services/user-course', () => ({
  ...jest.requireActual('../../src/services/user-course'),
  getUserCourseMembership: jest.fn(),
}));
jest.mock('../../src/services/user', () => ({ getUserById: jest.fn() }));
jest.mock('../../src/services/course', () => ({ getCourseById: jest.fn() }));
jest.mock('../../src/services/settings', () => ({ getSettings: jest.fn() }));
jest.mock('../../src/utils/auth', () => ({
  ...jest.requireActual('../../src/utils/auth'),
  isAppAdministrator: jest.fn(async (user) => user?.puid === 'admin-1'),
}));

const { getUserCourseMembership } = require('../../src/services/user-course');
const userService = require('../../src/services/user');
const { getCourseById } = require('../../src/services/course');
const settingsService = require('../../src/services/settings');
const { PERMISSION_KEYS } = require('../../src/utils/course-permissions');
const { getCourseAccessHandler } = require('../../src/controllers/users');

const COURSE_ID = 'course-1';
const OWNER = { _id: 'owner-1', puid: 'owner-1', affiliation: ['faculty'] };
const CO_INSTRUCTOR = { _id: 'prof-2', puid: 'prof-2', affiliation: ['faculty'] };
const TA = { _id: 'ta-1', puid: 'ta-1', affiliation: ['student', 'staff'], staffViaTaPromotion: true };
const STUDENT = { _id: 'stu-1', puid: 'stu-1', affiliation: ['student'] };
const ADMIN = { _id: 'admin-1', puid: 'admin-1', affiliation: [] };

const access = (user) => {
  const app = express();
  app.use((req, _res, next) => {
    req.user = user;
    next();
  });
  app.get('/course/:courseId/access', getCourseAccessHandler);
  return request(app).get(`/course/${COURSE_ID}/access`);
};

const allKeys = (value) => Object.fromEntries(PERMISSION_KEYS.map((key) => [key, value]));

beforeEach(() => {
  jest.clearAllMocks();
  getCourseById.mockResolvedValue({ _id: COURSE_ID, owner: 'owner-1' });
  settingsService.getSettings.mockResolvedValue({});
  userService.getUserById.mockImplementation(async (id) => [TA, STUDENT].find((u) => u._id === id));
  getUserCourseMembership.mockImplementation(async (userId) => {
    if (userId === 'admin-1') return null;
    if (userId === 'ta-1') return { userId, courseId: COURSE_ID, courseRole: 'ta', taPermissions: { questionBank: false } };
    return { userId, courseId: COURSE_ID };
  });
});

describe('GET /api/users/course/:courseId/access', () => {
  it('gives the owner every key', async () => {
    const res = await access(OWNER).expect(200);
    expect(res.body).toEqual({
      success: true,
      hasStaffAccess: true,
      role: 'faculty',
      courseRole: 'owner',
      permissions: allKeys(true),
    });
  });

  it('applies the owner co-instructor map to another instructor', async () => {
    settingsService.getSettings.mockResolvedValue({
      permissionDefaults: { instructor: { questionBank: false, approveQuestions: false }, staff: { questionBank: false, approveQuestions: false } },
    });

    const res = await access(CO_INSTRUCTOR).expect(200);

    expect(res.body).toMatchObject({ hasStaffAccess: true, role: 'faculty', courseRole: 'instructor' });
    expect(res.body.permissions).toMatchObject({
      courseMaterials: true,
      createQuiz: true,
      questionBank: false,
      approveQuestions: false,
      // Owner-only keys stay closed to co-instructors.
      managePermissions: false,
      archiveCourse: false,
    });
  });

  it('applies the TA map and closes pages TAs can never hold', async () => {
    const res = await access(TA).expect(200);

    expect(res.body).toMatchObject({ hasStaffAccess: true, role: 'ta', courseRole: 'ta' });
    expect(res.body.permissions).toMatchObject({
      dashboard: true,
      courseMaterials: true,
      questionBank: false,
      quizzes: false,
      users: false,
      settings: false,
      createQuiz: false,
    });
  });

  it('treats a promoted TA as a student in their other courses', async () => {
    getUserCourseMembership.mockResolvedValue({ userId: 'ta-1', courseId: COURSE_ID });

    const res = await access(TA).expect(200);

    expect(res.body).toEqual({
      success: true,
      hasStaffAccess: false,
      role: 'student',
      courseRole: null,
      permissions: allKeys(false),
    });
  });

  it('gives a student member no keys', async () => {
    const res = await access(STUDENT).expect(200);
    expect(res.body).toMatchObject({ hasStaffAccess: false, role: 'student', courseRole: null });
    expect(res.body.permissions).toEqual(allKeys(false));
  });

  it('answers an app administrator who is not a member, as staff', async () => {
    const res = await access(ADMIN).expect(200);
    expect(res.body).toEqual({
      success: true,
      hasStaffAccess: true,
      role: 'staff',
      courseRole: 'admin',
      permissions: allKeys(true),
    });
  });

  it('refuses anyone else who is not a member', async () => {
    getUserCourseMembership.mockResolvedValue(null);
    await access(CO_INSTRUCTOR).expect(403);
  });

  it('answers 401 when nobody is signed in', async () => {
    await access(null).expect(401);
  });

  it('reads the role and settings once', async () => {
    await access(CO_INSTRUCTOR).expect(200);
    expect(getCourseById).toHaveBeenCalledTimes(1);
    expect(settingsService.getSettings).toHaveBeenCalledTimes(1);
  });
});
