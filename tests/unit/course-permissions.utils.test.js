// utils/course-permissions.js: the catalog in shared/permission-catalog.json
// and the pure decision rule. Role resolution against real course data is
// covered cell by cell in course-permissions.matrix.test.js.

jest.mock('../../src/services/database', () => ({ connect: jest.fn() }));

const catalog = require('../../shared/permission-catalog.json');
const {
  COURSE_ROLES,
  PERMISSION_KEYS,
  isOpenToRole,
  resolvePermission,
  assertCoursePermission,
} = require('../../src/utils/course-permissions');
const { PERMISSION_KEYS: CO_KEYS } = require('../../src/utils/co-instructor-permissions');
const { ALL_TA_PERMISSION_KEYS } = require('../../src/utils/ta-permissions');

describe('permission catalog', () => {
  it('has unique keys', () => {
    expect(new Set(PERMISSION_KEYS).size).toBe(PERMISSION_KEYS.length);
  });

  it('only names known roles', () => {
    for (const perm of catalog.permissions) {
      for (const role of [...perm.roles, ...(perm.defaultOff || [])]) {
        expect(catalog.roles).toContain(role);
      }
    }
  });

  it('holds every key the older helpers check', () => {
    for (const key of [...Object.values(CO_KEYS), ...ALL_TA_PERMISSION_KEYS]) {
      expect(PERMISSION_KEYS).toContain(key);
    }
  });

  it('never opens settings to TAs', () => {
    expect(isOpenToRole(COURSE_ROLES.TA, 'settings')).toBe(false);
  });
});

describe('resolvePermission', () => {
  it('refuses when there is no role', () => {
    expect(resolvePermission(null, 'dashboard')).toBe(false);
  });

  it('refuses unknown keys for everyone but owners and admins', () => {
    expect(resolvePermission(COURSE_ROLES.INSTRUCTOR, 'nope')).toBe(false);
  });

  it('gives owners and admins every key whatever is stored', () => {
    for (const role of [COURSE_ROLES.OWNER, COURSE_ROLES.ADMIN]) {
      expect(resolvePermission(role, 'archiveCourse', [{ archiveCourse: false }])).toBe(true);
    }
  });

  it('never lets a stored map open a key the role cannot hold', () => {
    expect(resolvePermission(COURSE_ROLES.TA, 'createQuiz', [{ createQuiz: true }])).toBe(false);
    expect(resolvePermission(COURSE_ROLES.INSTRUCTOR, 'archiveCourse', [{ archiveCourse: true }])).toBe(false);
  });

  it('uses the most specific stored boolean, then the default', () => {
    expect(resolvePermission(COURSE_ROLES.INSTRUCTOR, 'questionBank', [{}, { questionBank: false }])).toBe(false);
    expect(resolvePermission(COURSE_ROLES.INSTRUCTOR, 'questionBank', [{ questionBank: true }, { questionBank: false }])).toBe(true);
    expect(resolvePermission(COURSE_ROLES.INSTRUCTOR, 'questionBank', [{}])).toBe(true);
  });

  it('ignores stored values that are not booleans', () => {
    expect(resolvePermission(COURSE_ROLES.STAFF, 'questionBank', [{ questionBank: 'false' }])).toBe(true);
  });
});

describe('assertCoursePermission', () => {
  it('sends a 403 and returns false when refused', async () => {
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    await expect(assertCoursePermission({ user: null }, res, 'course-1', 'dashboard')).resolves.toBe(false);
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith({
      success: false,
      error: "You don't have permission to do this in this course.",
    });
  });
});
