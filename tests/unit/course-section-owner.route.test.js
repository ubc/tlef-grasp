jest.mock('../../src/utils/course-permissions', () =>
  require('../fixtures/course-permissions-mock').create());
// Re-adding a section that already has an owner (issue #187).
//
// POST /api/courses/:courseId/sections must not hand another instructor's
// section to whoever "adds" it again. The requester takes a section over only
// when the UBC Academic API lists them as teaching it; otherwise the request is
// refused before anything (section, owner, roster) is written. The real
// courses router runs; services and the UBC Academic API are mocked.
const express = require('express');
const request = require('supertest');

jest.mock('../../src/services/database', () => ({ connect: jest.fn() }));

jest.mock('../../src/services/course', () => ({
  getCourseById: jest.fn(),
}));

jest.mock('../../src/services/course-section', () => ({
  upsertCourseSection: jest.fn(),
  transferSectionOwner: jest.fn(),
  getCourseSections: jest.fn(),
  upsertUserCourseSection: jest.fn(),
  getUserCourseSections: jest.fn(),
  getSectionStudents: jest.fn(),
  getSectionsByOwner: jest.fn(),
  getSectionsForViewer: jest.fn(),
  getSectionsOwnedByUser: jest.fn(),
}));

jest.mock('../../src/services/user-course', () => {
  const { MEMBERSHIP_SOURCES } = jest.requireActual('../../src/services/user-course');
  return {
    MEMBERSHIP_SOURCES,
    createUserCourse: jest.fn(),
    isUserInCourse: jest.fn(),
    getUserCourses: jest.fn(),
    setUserCourseOrder: jest.fn(),
    getCourseUsers: jest.fn(),
  };
});

jest.mock('../../src/services/user', () => ({
  createOrUpdateUser: jest.fn(),
  getUserByPuid: jest.fn(),
  updateUserLegalName: jest.fn(),
}));

jest.mock('../../src/services/ubcApiService', () => ({
  getStudentsWithSectionsByIds: jest.fn(),
  getCourseSectionsByIds: jest.fn(),
  getInstructorSections: jest.fn(),
}));

jest.mock('../../src/utils/auth', () => ({
  ...jest.requireActual('../../src/utils/auth'),
  isFaculty: jest.fn(),
  isStaff: jest.fn(),
  isAppAdministrator: jest.fn(),
}));

const { getCourseById } = require('../../src/services/course');
const courseSectionService = require('../../src/services/course-section');
const userCourseService = require('../../src/services/user-course');
const ubcApiService = require('../../src/services/ubcApiService');
const { isFaculty, isAppAdministrator } = require('../../src/utils/auth');
const { buildCourseCode } = require('../../src/utils/slug');
const coursesRouter = require('../../src/routes/courses');

const OWNER_ID = 'owner-1';
const CO_INSTRUCTOR = { _id: 'co-1', puid: 'PUIDCO' };

function buildApp(user) {
  const app = express();
  app.use((req, _res, next) => {
    req.user = user;
    next();
  });
  app.use('/api/courses', coursesRouter);
  return app;
}

function ubcSection(id) {
  return {
    courseSectionId: id,
    sectionNumber: `L${id}`,
    course: { title: 'Cell Biology', courseSubject: { code: 'BIOL' }, courseNumber: '200' },
  };
}

function addSections(user, sectionIds, { syncStudents = true } = {}) {
  ubcApiService.getCourseSectionsByIds.mockResolvedValue(sectionIds.map(ubcSection));
  return request(buildApp(user))
    .post('/api/courses/course-1/sections')
    .send({ sectionIds, academicPeriod: 'W2026', academicPeriodName: '2026W', syncStudents });
}

const OWNED_BY_OWNER = {
  sectionId: '101',
  owner: OWNER_ID,
  lmsLink: { provider: 'canvas', externalCourseId: '42', externalSectionId: '501' },
};

beforeEach(() => {
  jest.clearAllMocks();
  getCourseById.mockResolvedValue({
    _id: 'course-1',
    owner: OWNER_ID,
    courseCode: buildCourseCode('Cell Biology', undefined),
  });
  isFaculty.mockResolvedValue(true);
  isAppAdministrator.mockResolvedValue(false);
  userCourseService.isUserInCourse.mockResolvedValue(true);
  courseSectionService.getCourseSections.mockResolvedValue([OWNED_BY_OWNER]);
  courseSectionService.transferSectionOwner.mockResolvedValue(true);
  ubcApiService.getInstructorSections.mockResolvedValue([]);
  ubcApiService.getStudentsWithSectionsByIds.mockResolvedValue([]);
});

describe('POST /api/courses/:courseId/sections — sections someone else owns', () => {
  it('refuses to re-add a section another instructor owns, writing nothing', async () => {
    const response = await addSections(CO_INSTRUCTOR, ['101', '102']);

    expect(response.status).toBe(409);
    expect(response.body.error).toMatch(/Section L101 already belongs to another instructor/);
    expect(response.body.sections).toEqual(['101']);
    expect(ubcApiService.getInstructorSections).toHaveBeenCalledWith('PUIDCO', 'W2026');
    // Owner, Canvas link and roster stay as they were; the new section in the
    // same request is not added either.
    expect(courseSectionService.upsertCourseSection).not.toHaveBeenCalled();
    expect(courseSectionService.transferSectionOwner).not.toHaveBeenCalled();
    expect(ubcApiService.getStudentsWithSectionsByIds).not.toHaveBeenCalled();
  });

  it('refuses a requester without a PUID, who cannot be checked', async () => {
    const response = await addSections({ _id: 'co-1' }, ['101']);

    expect(response.status).toBe(409);
    expect(ubcApiService.getInstructorSections).not.toHaveBeenCalled();
    expect(courseSectionService.upsertCourseSection).not.toHaveBeenCalled();
  });

  it('502s, writing nothing, when the Academic API cannot say who teaches the section', async () => {
    ubcApiService.getInstructorSections.mockRejectedValue(new Error('down'));

    const response = await addSections(CO_INSTRUCTOR, ['101']);

    expect(response.status).toBe(502);
    expect(courseSectionService.upsertCourseSection).not.toHaveBeenCalled();
    expect(courseSectionService.transferSectionOwner).not.toHaveBeenCalled();
  });

  it('lets an instructor the Academic API lists as teaching the section take it over', async () => {
    ubcApiService.getInstructorSections.mockResolvedValue([{ key: '101' }]);

    const response = await addSections(CO_INSTRUCTOR, ['101']);

    expect(response.status).toBe(200);
    expect(response.body.takenOver).toEqual(['101']);
    expect(courseSectionService.transferSectionOwner).toHaveBeenCalledWith('course-1', '101', 'co-1');
  });
});

describe('POST /api/courses/:courseId/sections — unchanged paths', () => {
  it('adds a new section with the requester as owner, without asking the Academic API who teaches it', async () => {
    const response = await addSections(CO_INSTRUCTOR, ['102'], { syncStudents: false });

    expect(response.status).toBe(200);
    expect(response.body.takenOver).toEqual([]);
    expect(courseSectionService.upsertCourseSection).toHaveBeenCalledWith('course-1', expect.objectContaining({
      sectionId: '102',
      owner: 'co-1',
    }));
    expect(ubcApiService.getInstructorSections).not.toHaveBeenCalled();
    expect(courseSectionService.transferSectionOwner).not.toHaveBeenCalled();
  });

  it('adds a section that has no owner yet', async () => {
    courseSectionService.getCourseSections.mockResolvedValue([{ sectionId: '101' }]);

    const response = await addSections(CO_INSTRUCTOR, ['101'], { syncStudents: false });

    expect(response.status).toBe(200);
    expect(courseSectionService.upsertCourseSection).toHaveBeenCalledWith('course-1', expect.objectContaining({
      sectionId: '101',
      owner: 'co-1',
    }));
    expect(ubcApiService.getInstructorSections).not.toHaveBeenCalled();
  });

  it('lets the owner re-add their own section', async () => {
    const response = await addSections({ _id: OWNER_ID, puid: 'PUIDOWNER' }, ['101'], { syncStudents: false });

    expect(response.status).toBe(200);
    expect(courseSectionService.upsertCourseSection).toHaveBeenCalledTimes(1);
    expect(ubcApiService.getInstructorSections).not.toHaveBeenCalled();
    expect(courseSectionService.transferSectionOwner).not.toHaveBeenCalled();
  });
});
