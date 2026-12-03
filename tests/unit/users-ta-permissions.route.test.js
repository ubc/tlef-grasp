jest.mock('../../src/utils/course-permissions', () =>
  require('../fixtures/course-permissions-mock').create());
const coursePermissions = require('../fixtures/course-permissions-mock');
// The TA-restricted paths of the roster (GET /course/:courseId). Setting a
// TA's permissions is covered in users-member-permissions.route.test.js.

const express = require('express');
const request = require('supertest');

jest.mock('../../src/services/database', () => ({
  connect: jest.fn(),
}));

jest.mock('../../src/services/user-course', () => {
  const { MEMBERSHIP_SOURCES } = jest.requireActual('../../src/services/user-course');
  return {
    MEMBERSHIP_SOURCES,
    getCourseUsers: jest.fn(),
    createUserCourse: jest.fn(),
    deleteUserCourse: jest.fn(),
    isUserInCourse: jest.fn(),
    getUserCourseMembership: jest.fn(),
    setUserCourseRole: jest.fn(),
    setUserCoursePermissions: jest.fn(),
    countTaMemberships: jest.fn(),
    revokePromotedStaffIfNoTaCourses: (...args) => require('../fixtures/ta-demotion').revokeViaMocks(...args),
  };
});

jest.mock('../../src/services/course-access-log', () => {
  const { ACCESS_ACTIONS } = jest.requireActual('../../src/services/course-access-log');
  return {
    ACCESS_ACTIONS,
    recordCourseAccessEvent: jest.fn(),
    getCourseAccessLog: jest.fn(),
  };
});


jest.mock('../../src/services/user', () => ({
  getUserById: jest.fn(),
  grantPromotedStaffAffiliation: jest.fn(),
  revokePromotedStaffAffiliation: jest.fn(),
}));

jest.mock('../../src/services/course', () => ({
  getCourseById: jest.fn(),
}));

// Roster rows resolve each member's permissions against the course defaults.
jest.mock('../../src/services/settings', () => ({
  getSettings: jest.fn().mockResolvedValue({}),
}));

jest.mock('../../src/services/course-section', () => ({
  getSectionsOwnedByUser: jest.fn(),
}));

const userCourseService = require('../../src/services/user-course');
const courseSectionService = require('../../src/services/course-section');
const usersRouter = require('../../src/routes/users');

const COURSE_ID = 'course-1';

const instructor = { _id: 'prof-1', id: 'prof-1', puid: 'prof-1', affiliation: ['faculty'] };
const taUser = {
  _id: 'ta-1',
  id: 'ta-1',
  puid: 'ta-1',
  affiliation: ['student', 'staff'],
  staffViaTaPromotion: true,
};
const studentUser = { _id: 'stu-1', id: 'stu-1', puid: 'stu-1', affiliation: ['student'] };

// Callers' roles in the course, for the shared permission mock.
beforeEach(() => {
  coursePermissions.setRoleFor(instructor._id, 'instructor');
  coursePermissions.setRoleFor(taUser._id, 'ta');
  coursePermissions.setRoleFor(studentUser._id, null);
});

function buildApp(user) {
  const app = express();
  app.use((req, _res, next) => {
    req.user = user;
    next();
  });
  app.use('/api/users', usersRouter);
  return app;
}

const rosterUrl = `/api/users/course/${COURSE_ID}`;

afterEach(() => {
  jest.clearAllMocks();
});

const { grantTaPage } = require('../fixtures/ta-grant');

describe('GET /api/users/course/:courseId (roster gated by the users permission)', () => {
  it('blocks a TA whose map withholds the users permission', async () => {
    userCourseService.isUserInCourse.mockResolvedValue(true);
    userCourseService.getUserCourseMembership.mockResolvedValue({
      userId: 'ta-1',
      courseId: COURSE_ID,
      courseRole: 'ta',
      taPermissions: { users: false },
    });

    const res = await request(buildApp(taUser)).get(rosterUrl);

    expect(res.status).toBe(403);
    expect(userCourseService.getCourseUsers).not.toHaveBeenCalled();
  });

  // Users is not a page TAs can be granted, so a map saying otherwise is
  // ignored. When it is added to TA_GRANTABLE_PERMISSION_KEYS, the next test
  // shows what such a TA then gets.
  it('refuses a TA even when their map grants the users permission', async () => {
    userCourseService.isUserInCourse.mockResolvedValue(true);
    userCourseService.getUserCourseMembership.mockResolvedValue({
      userId: 'ta-1',
      courseId: COURSE_ID,
      courseRole: 'ta',
      taPermissions: { users: true },
    });

    const res = await request(buildApp(taUser)).get(rosterUrl);

    expect(res.status).toBe(403);
    expect(userCourseService.getCourseUsers).not.toHaveBeenCalled();
  });

  it('allows a TA whose map grants the users permission once Users is grantable', async () => {
    const release = grantTaPage('users');
    try {
    userCourseService.isUserInCourse.mockResolvedValue(true);
    userCourseService.getUserCourseMembership.mockResolvedValue({
      userId: 'ta-1',
      courseId: COURSE_ID,
      courseRole: 'ta',
      taPermissions: { users: true, questionBank: false },
    });
    userCourseService.getCourseUsers.mockResolvedValue([
      {
        userId: 'ta-1',
        courseRole: 'ta',
        taPermissions: { users: true, questionBank: false },
        user: taUser,
        sections: [],
      },
    ]);
    courseSectionService.getSectionsOwnedByUser.mockResolvedValue([]);

    const res = await request(buildApp(taUser)).get(rosterUrl);

    expect(res.status).toBe(200);
    expect(res.body.users).toHaveLength(1);
    // Staff rows carry their own settings and the result, for the editor.
    expect(res.body.users[0]).toMatchObject({
      permissionRole: 'ta',
      permissionOverrides: { users: true, questionBank: false },
    });
    expect(res.body.users[0].permissions.questionBank).toBe(false);
    expect(res.body.users[0].permissions.dashboard).toBe(true);
    expect(res.body.users[0].defaultPermissions.questionBank).toBe(true);
    expect(res.body.users[0]).not.toHaveProperty('taPermissions');
    } finally {
      release();
    }
  });
});
