// The request-level checks in utils/course-permissions.js: canInCourse and
// assertCoursePermission cache the role lookup on the request, and
// requireCoursePermission guards a route. Also checks that every permission
// key the server names in a check exists in the catalogue, since a typo would
// otherwise just refuse everyone.

const fs = require('fs');
const path = require('path');
const express = require('express');
const request = require('supertest');

jest.mock('../../src/services/database', () => ({ connect: jest.fn() }));
jest.mock('../../src/services/user-course', () => ({ getUserCourseMembership: jest.fn() }));
jest.mock('../../src/services/user', () => ({ getUserById: jest.fn() }));
jest.mock('../../src/services/course', () => ({ getCourseById: jest.fn() }));
jest.mock('../../src/services/settings', () => ({ getSettings: jest.fn() }));

const { getUserCourseMembership } = require('../../src/services/user-course');
const { getCourseById } = require('../../src/services/course');
const settingsService = require('../../src/services/settings');
const {
  PERMISSION_KEYS,
  READ_ACCESS,
  canInCourse,
  canAnyInCourse,
  assertAnyCoursePermission,
  courseRoleFor,
  assertCoursePermission,
  requireCoursePermission,
} = require('../../src/utils/course-permissions');

const COURSE_ID = 'course-1';
const INSTRUCTOR = { _id: 'prof-2', puid: 'prof-2', affiliation: ['faculty'] };
const STUDENT = { _id: 'stu-1', puid: 'stu-1', affiliation: ['student'] };
const TA = { _id: 'ta-1', puid: 'ta-1', affiliation: ['student', 'staff'], staffViaTaPromotion: true };

const makeRes = () => {
  const res = {};
  res.status = jest.fn(() => res);
  res.json = jest.fn(() => res);
  return res;
};

beforeEach(() => {
  getUserCourseMembership.mockResolvedValue({ userId: 'prof-2', courseId: COURSE_ID });
  getCourseById.mockResolvedValue({ _id: COURSE_ID, owner: 'owner-1' });
  settingsService.getSettings.mockResolvedValue({ permissionDefaults: { instructor: { questionBank: false }, staff: { questionBank: false } } });
});

describe('canInCourse', () => {
  it('decides each key from one lookup per course per request', async () => {
    const req = { user: INSTRUCTOR };

    await expect(canInCourse(req, COURSE_ID, 'courseMaterials')).resolves.toBe(true);
    await expect(canInCourse(req, COURSE_ID, 'questionBank')).resolves.toBe(false);
    await expect(canInCourse(req, COURSE_ID, 'approveQuestions')).resolves.toBe(true);
    await expect(courseRoleFor(req, COURSE_ID)).resolves.toBe('instructor');

    expect(getUserCourseMembership).toHaveBeenCalledTimes(1);
    expect(getCourseById).toHaveBeenCalledTimes(1);
    expect(settingsService.getSettings).toHaveBeenCalledTimes(1);
  });

  it('does not share the cache between requests', async () => {
    await canInCourse({ user: INSTRUCTOR }, COURSE_ID, 'courseMaterials');
    await canInCourse({ user: INSTRUCTOR }, COURSE_ID, 'courseMaterials');
    expect(getUserCourseMembership).toHaveBeenCalledTimes(2);
  });

  it('looks each course up separately', async () => {
    const req = { user: INSTRUCTOR };
    await canInCourse(req, COURSE_ID, 'courseMaterials');
    await canInCourse(req, 'course-2', 'courseMaterials');
    expect(getUserCourseMembership).toHaveBeenCalledTimes(2);
  });

  it('tries again after a failed lookup instead of caching the failure', async () => {
    const req = { user: INSTRUCTOR };
    getUserCourseMembership.mockRejectedValueOnce(new Error('db down'));
    await expect(canInCourse(req, COURSE_ID, 'courseMaterials')).rejects.toThrow('db down');
    await expect(canInCourse(req, COURSE_ID, 'courseMaterials')).resolves.toBe(true);
  });

  it('refuses an unknown key, a missing user and a missing course', async () => {
    await expect(canInCourse({ user: INSTRUCTOR }, COURSE_ID, 'noSuchKey')).resolves.toBe(false);
    await expect(canInCourse({}, COURSE_ID, 'courseMaterials')).resolves.toBe(false);
    await expect(canInCourse({ user: INSTRUCTOR }, undefined, 'courseMaterials')).resolves.toBe(false);
  });

  it('refuses someone with no role in the course', async () => {
    await expect(canInCourse({ user: STUDENT }, COURSE_ID, 'dashboard')).resolves.toBe(false);
  });
});

describe('assertCoursePermission', () => {
  it('passes a custom refusal message through', async () => {
    const res = makeRes();
    await expect(
      assertCoursePermission({ user: INSTRUCTOR }, res, COURSE_ID, 'archiveCourse', 'Owner only')
    ).resolves.toBe(false);
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith({ success: false, error: 'Owner only' });
  });
});

describe('reads that several pages share', () => {
  it('only name catalogue keys', () => {
    for (const keys of Object.values(READ_ACCESS)) {
      for (const key of keys) expect(PERMISSION_KEYS).toContain(key);
    }
  });

  it('let a TA read what the pages they can open show, and nothing else', async () => {
    // A TA left with only the dashboard still sees its progress panel.
    getUserCourseMembership.mockResolvedValue({
      courseRole: 'ta',
      permissions: { courseMaterials: false, questionGeneration: false, questionBank: false },
    });
    const req = { user: TA };
    await expect(canAnyInCourse(req, COURSE_ID, READ_ACCESS.objectives)).resolves.toBe(true);
    await expect(canAnyInCourse(req, COURSE_ID, READ_ACCESS.materials)).resolves.toBe(true);
    await expect(canAnyInCourse(req, COURSE_ID, READ_ACCESS.questions)).resolves.toBe(true);
    // Unpublished quizzes and answers, and course settings, stay closed.
    await expect(canAnyInCourse(req, COURSE_ID, READ_ACCESS.quizzesAsStaff)).resolves.toBe(false);
    await expect(canAnyInCourse(req, COURSE_ID, READ_ACCESS.questionExport)).resolves.toBe(false);
    await expect(canInCourse(req, COURSE_ID, 'settings')).resolves.toBe(false);
  });

  it('refuse someone with none of the keys', async () => {
    getUserCourseMembership.mockResolvedValue({
      courseRole: 'ta',
      permissions: { dashboard: false, courseMaterials: false, questionGeneration: false, questionBank: false },
    });
    const res = makeRes();
    await expect(
      assertAnyCoursePermission({ user: TA }, res, COURSE_ID, READ_ACCESS.materials)
    ).resolves.toBe(false);
    expect(res.status).toHaveBeenCalledWith(403);
  });

  it('refuse students outright', async () => {
    await expect(canAnyInCourse({ user: STUDENT }, COURSE_ID, READ_ACCESS.objectives)).resolves.toBe(false);
  });
});

describe('requireCoursePermission', () => {
  const buildApp = (user, options) => {
    const app = express();
    app.use((req, _res, next) => {
      req.user = user;
      next();
    });
    app.get('/course/:courseId/thing', requireCoursePermission('courseMaterials', options), (_req, res) =>
      res.json({ ok: true })
    );
    return app;
  };

  it('lets someone holding the key through', async () => {
    await request(buildApp(INSTRUCTOR)).get(`/course/${COURSE_ID}/thing`).expect(200, { ok: true });
  });

  it('refuses someone without it', async () => {
    const res = await request(buildApp(STUDENT)).get(`/course/${COURSE_ID}/thing`);
    expect(res.status).toBe(403);
  });

  it('answers 401 when nobody is signed in', async () => {
    await request(buildApp(null)).get(`/course/${COURSE_ID}/thing`).expect(401);
  });

  it('takes the course from a resolver, and 404s when it finds none', async () => {
    const resolve = jest.fn(async (req) => (req.query.quiz === 'known' ? COURSE_ID : null));
    await request(buildApp(INSTRUCTOR, { resolve })).get('/course/x/thing?quiz=known').expect(200);
    await request(buildApp(INSTRUCTOR, { resolve })).get('/course/x/thing?quiz=gone').expect(404);
  });

  it('refuses to build a guard for an unknown key', () => {
    expect(() => requireCoursePermission('noSuchKey')).toThrow(/Unknown course permission/);
  });
});

describe('keys named in server code', () => {
  const SRC = path.join(__dirname, '../../src');
  const files = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.js')) files.push(full);
    }
  };
  walk(SRC);

  const CALL = /(?:assertCoursePermission\([^,]+,[^,]+,[^,]+,|canInCourse\([^,]+,[^,]+,|requireCoursePermission\()\s*['"]([A-Za-z]+)['"]/g;
  const used = [];
  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8');
    for (const match of text.matchAll(CALL)) used.push([path.relative(SRC, file), match[1]]);
  }

  it('finds the checks it is meant to look at', () => {
    expect(used.length).toBeGreaterThan(40);
  });

  it.each(used)('%s names a catalogue key (%s)', (_file, key) => {
    expect(PERMISSION_KEYS).toContain(key);
  });
});
