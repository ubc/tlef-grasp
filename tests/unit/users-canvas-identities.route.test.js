// The users API never sends a person's Canvas identities. Roster sync stores
// each student's Canvas account under grasp_user.lmsAccounts (SIS user id,
// login id, Canvas name); the Users page is open to TAs, so its rows, and the
// faculty-only "add people" search, must carry chosen fields only, never the
// user document.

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
    setUserCourseTaPermissions: jest.fn(),
    countTaMemberships: jest.fn(),
    revokePromotedStaffIfNoTaCourses: (...args) => require('../fixtures/ta-demotion').revokeViaMocks(...args),
  };
});

// Instructors and staff read the course's permission defaults from settings.
jest.mock('../../src/services/settings', () => ({ getSettings: jest.fn().mockResolvedValue({}) }));

jest.mock('../../src/services/user', () => ({
  searchUsersNotInCourse: jest.fn(),
  getUserById: jest.fn(),
  grantPromotedStaffAffiliation: jest.fn(),
  revokePromotedStaffAffiliation: jest.fn(),
}));

jest.mock('../../src/services/course-access-log', () => {
  const { ACCESS_ACTIONS } = jest.requireActual('../../src/services/course-access-log');
  return {
    ACCESS_ACTIONS,
    recordCourseAccessEvent: jest.fn(),
    getCourseAccessLog: jest.fn(),
  };
});

jest.mock('../../src/services/course', () => ({
  getCourseById: jest.fn(),
}));

jest.mock('../../src/services/course-section', () => ({
  getSectionsOwnedByUser: jest.fn(),
}));

const userCourseService = require('../../src/services/user-course');
const userService = require('../../src/services/user');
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

// What roster sync records for a student (services/user.js upsertUserLmsAccount).
const CANVAS_ACCOUNT = {
  provider: 'canvas',
  instance: 'https://canvas.example.test',
  externalUserId: '9001',
  sisUserId: 'S7654321',
  loginId: 'stu-cwl-login',
  name: 'Canvas Name',
};
const CANVAS_VALUES = /lmsAccounts|S7654321|stu-cwl-login|Canvas Name/;

function buildApp(user) {
  const app = express();
  app.use((req, _res, next) => {
    req.user = user;
    next();
  });
  app.use('/api/users', usersRouter);
  return app;
}

afterEach(() => {
  jest.clearAllMocks();
});

const { grantTaPage } = require('../fixtures/ta-grant');

describe('GET /api/users/course/:courseId', () => {
  // Users is not a page TAs can be granted today; this keeps the privacy of a
  // TA's roster covered for when it is.
  it('sends a TA the roster without anyone\'s user document or Canvas identities', async () => {
    const release = grantTaPage('users');
    try {
    userCourseService.isUserInCourse.mockResolvedValue(true);
    userCourseService.getUserCourseMembership.mockResolvedValue({ courseRole: 'ta' });
    // getCourseUsers keeps the full document under `user` for the role checks.
    userCourseService.getCourseUsers.mockResolvedValue([
      {
        userId: 'ta-1',
        courseRole: 'ta',
        displayName: 'TA One',
        user: { ...taUser, lmsAccounts: [CANVAS_ACCOUNT] },
        sections: [],
      },
      {
        userId: 'stu-1',
        source: 'manual',
        displayName: 'Student One',
        email: 'stu1@student.ubc.ca',
        user: { _id: 'stu-1', puid: 'stu-1', affiliation: ['student'], lmsAccounts: [CANVAS_ACCOUNT] },
        sections: [],
      },
    ]);
    courseSectionService.getSectionsOwnedByUser.mockResolvedValue([]);

    const res = await request(buildApp(taUser)).get(`/api/users/course/${COURSE_ID}`);

    expect(res.status).toBe(200);
    expect(res.body.users.map((row) => [row.userId, row.courseRole])).toEqual([
      ['ta-1', 'ta'],
      ['stu-1', 'student'],
    ]);
    expect(res.body.users[1]).toEqual(
      expect.objectContaining({ displayName: 'Student One', email: 'stu1@student.ubc.ca' })
    );
    for (const row of res.body.users) expect(row).not.toHaveProperty('user');
    expect(JSON.stringify(res.body)).not.toMatch(CANVAS_VALUES);
    } finally {
      release();
    }
  });

  it('sends an instructor their section\'s students without Canvas identities', async () => {
    userCourseService.isUserInCourse.mockResolvedValue(true);
    userCourseService.getUserCourseMembership.mockResolvedValue({});
    userCourseService.getCourseUsers.mockResolvedValue([
      {
        userId: 'stu-2',
        source: 'roster-sync',
        displayName: 'Student Two',
        user: { _id: 'stu-2', puid: 'stu-2', affiliation: ['student'], lmsAccounts: [CANVAS_ACCOUNT] },
        sections: ['101'],
      },
    ]);
    courseSectionService.getSectionsOwnedByUser.mockResolvedValue([{ sectionId: '101' }]);

    const res = await request(buildApp(instructor)).get(`/api/users/course/${COURSE_ID}`);

    expect(res.status).toBe(200);
    expect(res.body.users).toEqual([
      expect.objectContaining({ userId: 'stu-2', sections: ['101'], courseRole: 'student' }),
    ]);
    expect(res.body.users[0]).not.toHaveProperty('user');
    expect(JSON.stringify(res.body)).not.toMatch(CANVAS_VALUES);
  });
});

describe('GET /api/users/search/not-in-course/:courseId', () => {
  it('lists matching accounts by summary fields only', async () => {
    userCourseService.isUserInCourse.mockResolvedValue(true);
    userService.searchUsersNotInCourse.mockResolvedValue([
      {
        _id: 'stu-3',
        puid: 'stu-3',
        email: 'stu3@student.ubc.ca',
        displayName: 'Student Three',
        legalName: 'Student Three',
        affiliation: ['student'],
        lmsAccounts: [CANVAS_ACCOUNT],
      },
    ]);

    const res = await request(buildApp(instructor))
      .get(`/api/users/search/not-in-course/${COURSE_ID}?q=student`);

    expect(res.status).toBe(200);
    expect(res.body.users).toEqual([
      expect.objectContaining({ _id: 'stu-3', email: 'stu3@student.ubc.ca' }),
    ]);
    expect(res.body.users[0]).not.toHaveProperty('lmsAccounts');
    expect(JSON.stringify(res.body)).not.toMatch(CANVAS_VALUES);
  });
});

// The full not-in-course lists were replaced by the search above (issue #115)
// and removed (issue #189).
describe('removed not-in-course list routes', () => {
  it.each(['staff', 'students', 'all'])('/%s/not-in-course returns 404', async (list) => {
    userCourseService.isUserInCourse.mockResolvedValue(true);

    const res = await request(buildApp(instructor))
      .get(`/api/users/${list}/not-in-course/${COURSE_ID}`);

    expect(res.status).toBe(404);
  });
});
