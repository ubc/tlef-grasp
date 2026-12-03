// Stand-in for src/utils/course-permissions.js in controller and route tests.
//
//   jest.mock('../../src/utils/course-permissions', () =>
//     require('../fixtures/course-permissions-mock').create());
//   const coursePermissions = require('../fixtures/course-permissions-mock');
//   coursePermissions.setRole('ta', { questionBank: false });
//
// Tests say which course role the caller holds (and, optionally, the stored
// map that applies to them); every key is then decided by the real catalogue
// and the real resolver, so a test cannot drift from what production allows.
// The default, restored before every test, is an instructor with nothing
// stored. Roles can be set per user
// id with setRoleFor, for tests with more than one person in a request.
// checks() lists every course and key a handler asked about.

const state = { role: 'instructor', layer: {}, byUser: new Map(), checks: [] };

const userIdOf = (user) => String(user?._id || user?.id || '');

function reset() {
  state.role = 'instructor';
  state.layer = {};
  state.byUser = new Map();
  state.checks = [];
}

/** Every key checked since the test began, as { courseId, key }. */
function checks() {
  return state.checks.map((c) => ({ ...c }));
}

/** The caller's course role ('admin', 'owner', 'instructor', 'staff', 'ta' or null). */
function setRole(role, layer = {}) {
  state.role = role;
  state.layer = layer;
}

function setRoleFor(userId, role, layer = {}) {
  state.byUser.set(String(userId), { role, layer });
}

function create() {
  // Each test starts from the default; registered from the test file's top
  // level, where its jest.mock factory runs.
  beforeEach(reset);
  // Plain functions, not jest.fn: tests that reset every mock must not wipe
  // the decision.
  const actual = jest.requireActual('../../src/utils/course-permissions');

  const roleOf = (user) => state.byUser.get(userIdOf(user)) || state;

  const decide = (user, courseId, key) => {
    state.checks.push({ courseId: courseId == null ? courseId : String(courseId), key });
    if (!courseId || !actual.PERMISSION_KEYS.includes(key)) return false;
    // Many handler tests build a request without a user; they get the
    // default role. (The real module refuses a request with no user.)
    const { role, layer } = roleOf(user);
    return actual.resolvePermission(role, key, [layer]);
  };

  const canInCourse = async (req, courseId, key) => decide(req?.user, courseId, key);
  const hasCoursePermission = async (user, courseId, key) => decide(user, courseId, key);
  const courseRoleFor = async (req, courseId) =>
    courseId ? roleOf(req?.user).role : null;

  const coursePermissionsFor = async (req, courseId) => {
    const { role, layer } = courseId ? roleOf(req?.user) : { role: null, layer: {} };
    const permissions = {};
    for (const key of actual.PERMISSION_KEYS) {
      permissions[key] = actual.resolvePermission(role, key, [layer]);
    }
    return { role, permissions };
  };

  const assertCoursePermission = async (req, res, courseId, key, message) => {
    if (decide(req?.user, courseId, key)) return true;
    res.status(403).json({
      success: false,
      error: message || "You don't have permission to do this in this course.",
    });
    return false;
  };

  const canAnyInCourse = async (req, courseId, keys) => keys.some((key) => decide(req?.user, courseId, key));

  const assertAnyCoursePermission = async (req, res, courseId, keys, message) => {
    if (await canAnyInCourse(req, courseId, keys)) return true;
    res.status(403).json({
      success: false,
      error: message || "You don't have permission to do this in this course.",
    });
    return false;
  };

  // The staff role, without ownership (an owner is an instructor here).
  const getCourseStaffRole = async (user, courseId) => {
    if (!user || !courseId) return { role: null, membership: null };
    const { role } = roleOf(user);
    return { role: role === 'owner' ? 'instructor' : role, membership: null };
  };

  const requireCoursePermission = (key, { resolve } = {}) => async (req, res, next) => {
    try {
      if (!req.user) {
        return res.status(401).json({ success: false, error: 'Authentication required', authenticated: false });
      }
      const courseId = resolve ? await resolve(req) : req.params.courseId;
      if (!courseId) return res.status(404).json({ success: false, error: 'Not found' });
      if (!(await assertCoursePermission(req, res, courseId, key))) return;
      next();
    } catch (error) {
      next(error);
    }
  };

  return {
    ...actual,
    canInCourse,
    hasCoursePermission,
    courseRoleFor,
    coursePermissionsFor,
    canAnyInCourse,
    assertCoursePermission,
    assertAnyCoursePermission,
    getCourseStaffRole,
    requireCoursePermission,
  };
}

module.exports = { create, reset, setRole, setRoleFor, checks };
