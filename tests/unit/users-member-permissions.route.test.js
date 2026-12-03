// PUT /api/users/course/:courseId/permissions sets one member's own
// permission settings. It runs the real resolver: TAs can be set by anyone
// holding manageTaRoles, instructors and staff only by someone holding
// managePermissions (the owner, by default); nobody sets their own, and the
// owner and app administrators are never set.

const express = require('express');
const request = require('supertest');

jest.mock('../../src/services/database', () => ({ connect: jest.fn() }));
jest.mock('../../src/services/user-course', () => ({
  ...jest.requireActual('../../src/services/user-course'),
  getUserCourseMembership: jest.fn(),
  setUserCoursePermissions: jest.fn(),
}));
jest.mock('../../src/services/user', () => ({ getUserById: jest.fn() }));
jest.mock('../../src/services/course', () => ({ getCourseById: jest.fn() }));
jest.mock('../../src/services/settings', () => ({ getSettings: jest.fn() }));
jest.mock('../../src/services/course-access-log', () => ({
  ...jest.requireActual('../../src/services/course-access-log'),
  recordCourseAccessEvent: jest.fn(),
}));
jest.mock('../../src/utils/auth', () => ({
  ...jest.requireActual('../../src/utils/auth'),
  isAppAdministrator: jest.fn(async (user) => user?.puid === 'admin-1'),
}));

const userCourse = require('../../src/services/user-course');
const userService = require('../../src/services/user');
const { getCourseById } = require('../../src/services/course');
const settingsService = require('../../src/services/settings');
const { recordCourseAccessEvent } = require('../../src/services/course-access-log');
const { updateMemberPermissionsHandler } = require('../../src/controllers/users');

const COURSE_ID = 'course-1';
const people = {
  'owner-1': { _id: 'owner-1', puid: 'owner-1', affiliation: ['faculty'] },
  'prof-2': { _id: 'prof-2', puid: 'prof-2', affiliation: ['faculty'] },
  'prof-3': { _id: 'prof-3', puid: 'prof-3', affiliation: ['faculty'] },
  'staff-1': { _id: 'staff-1', puid: 'staff-1', affiliation: ['staff'] },
  'ta-1': { _id: 'ta-1', puid: 'ta-1', affiliation: ['student', 'staff'], staffViaTaPromotion: true },
  'stu-1': { _id: 'stu-1', puid: 'stu-1', affiliation: ['student'] },
  'admin-1': { _id: 'admin-1', puid: 'admin-1', affiliation: ['faculty'] },
};

const put = (actorId, body) => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.user = people[actorId];
    next();
  });
  app.put('/course/:courseId/permissions', updateMemberPermissionsHandler);
  return request(app).put(`/course/${COURSE_ID}/permissions`).send(body);
};

beforeEach(() => {
  jest.clearAllMocks();
  getCourseById.mockResolvedValue({ _id: COURSE_ID, owner: 'owner-1' });
  settingsService.getSettings.mockResolvedValue({ permissionDefaults: { ta: { courseMaterials: false } } });
  userService.getUserById.mockImplementation(async (id) => people[id] || null);
  userCourse.getUserCourseMembership.mockImplementation(async (userId) => {
    if (userId === 'ta-1') return { userId, courseId: COURSE_ID, courseRole: 'ta' };
    if (people[userId]) return { userId, courseId: COURSE_ID };
    return null;
  });
});

describe('PUT /api/users/course/:courseId/permissions', () => {
  it('lets a co-instructor set a TA, and answers with the result', async () => {
    const res = await put('prof-2', { userId: 'ta-1', permissions: { questionBank: false } }).expect(200);

    expect(userCourse.setUserCoursePermissions).toHaveBeenCalledWith('ta-1', COURSE_ID, { questionBank: false });
    expect(res.body.overrides).toEqual({ questionBank: false });
    expect(res.body.permissions).toMatchObject({
      dashboard: true,
      questionBank: false,
      // From the course TA default.
      courseMaterials: false,
      quizzes: false,
    });
    expect(recordCourseAccessEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        targetUserId: 'ta-1',
        actorUserId: 'prof-2',
        action: 'permissions-updated',
        role: 'ta',
        details: { permissions: { questionBank: false } },
      })
    );
  });

  it('lets the owner set a co-instructor and a staff member', async () => {
    await put('owner-1', { userId: 'prof-2', permissions: { approveQuestions: false } }).expect(200);
    expect(userCourse.setUserCoursePermissions).toHaveBeenLastCalledWith('prof-2', COURSE_ID, {
      approveQuestions: false,
    });

    await put('owner-1', { userId: 'staff-1', permissions: { quizScores: false } }).expect(200);
    expect(userCourse.setUserCoursePermissions).toHaveBeenLastCalledWith('staff-1', COURSE_ID, {
      quizScores: false,
    });
  });

  it('lets an app administrator set a co-instructor', async () => {
    await put('admin-1', { userId: 'prof-2', permissions: { analytics: false } }).expect(200);
  });

  it('goes back to the course defaults with an empty map', async () => {
    await put('prof-2', { userId: 'ta-1', permissions: {} }).expect(200);
    expect(userCourse.setUserCoursePermissions).toHaveBeenCalledWith('ta-1', COURSE_ID, {});
  });

  it('refuses a co-instructor setting another instructor', async () => {
    const res = await put('prof-2', { userId: 'prof-3', permissions: { approveQuestions: true } });
    expect(res.status).toBe(403);
    expect(userCourse.setUserCoursePermissions).not.toHaveBeenCalled();
  });

  it('refuses a co-instructor whose own manageTaRoles is off', async () => {
    userCourse.getUserCourseMembership.mockImplementation(async (userId) =>
      userId === 'prof-2'
        ? { userId, permissions: { manageTaRoles: false } }
        : { userId, courseRole: userId === 'ta-1' ? 'ta' : undefined }
    );
    const res = await put('prof-2', { userId: 'ta-1', permissions: {} });
    expect(res.status).toBe(403);
    expect(userCourse.setUserCoursePermissions).not.toHaveBeenCalled();
  });

  it('refuses staff and TAs, who hold neither key', async () => {
    await put('staff-1', { userId: 'ta-1', permissions: {} }).expect(403);
    await put('ta-1', { userId: 'staff-1', permissions: {} }).expect(403);
    expect(userCourse.setUserCoursePermissions).not.toHaveBeenCalled();
  });

  it('refuses changing your own permissions', async () => {
    await put('owner-1', { userId: 'owner-1', permissions: {} }).expect(400);
  });

  it('refuses setting the owner or an app administrator', async () => {
    await put('admin-1', { userId: 'owner-1', permissions: {} }).expect(400);
    await put('owner-1', { userId: 'admin-1', permissions: {} }).expect(400);
  });

  it('refuses a student and someone not in the course', async () => {
    await put('owner-1', { userId: 'stu-1', permissions: {} }).expect(400);
    await put('owner-1', { userId: 'nobody', permissions: {} }).expect(404);
  });

  it('refuses keys the person’s role can never hold, and junk', async () => {
    await put('prof-2', { userId: 'ta-1', permissions: { quizzes: true } }).expect(400);
    await put('prof-2', { userId: 'ta-1', permissions: { questionBank: 'no' } }).expect(400);
    await put('owner-1', { userId: 'prof-2', permissions: { archiveCourse: true } }).expect(400);
    await put('prof-2', { userId: 'ta-1' }).expect(400);
    expect(userCourse.setUserCoursePermissions).not.toHaveBeenCalled();
  });

  it('needs a userId', async () => {
    await put('owner-1', { permissions: {} }).expect(400);
  });
});
