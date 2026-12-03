/**
 * The one place that decides what someone may do inside a course (issue #80).
 *
 * Two questions, answered once each:
 *
 * 1. Which staff role does this user hold in this course? (getCourseStaffRole)
 *      'admin'      app administrator (APP_ADMINISTRATOR): every course
 *      'instructor' faculty member of the course
 *      'staff'      SAML staff member of the course
 *      'ta'         member whose course membership says courseRole 'ta'
 *      null         no staff role here: a student, a promoted TA outside their
 *                   TA course, or someone who is not a member
 *    The course owner is an instructor here; ownership only matters for
 *    permissions and is layered on by getCoursePermissionRole.
 *
 * 2. Does that role hold a permission key? (hasCoursePermission)
 *      admin, owner                 → always
 *      key not open to the role     → never  (shared/permission-catalog.json)
 *      otherwise, the first of      → the person's own setting
 *                                   → the course default for their role
 *                                   → the catalogue default (on, unless
 *                                     `defaultOff` names the role)
 *
 * Where the stored maps live:
 *   - Course defaults per role: course setting `permissionDefaults`
 *     ({ instructor, staff, ta }), edited by the owner in Settings. The older
 *     single co-instructor map is turned into these at startup.
 *   - A person's own settings: their membership's `permissions`. TA
 *     memberships written before it existed hold `taPermissions`, which is
 *     read the same way (and moved across at startup).
 * Every map holds only explicit booleans for keys the role can hold.
 *
 * Handlers call assertCoursePermission (or canInCourse, or the
 * requireCoursePermission middleware), which cache the lookup on the request.
 * Reads that several pages share use assertAnyCoursePermission with one of
 * READ_ACCESS. Whether someone sees a course as staff or as a student is
 * courseRoleFor (or getCourseStaffRole) being non-null.
 */

const catalog = require('../../shared/permission-catalog.json');
const { isFaculty, isStaff, isAppAdministrator } = require('./auth');
const { getUserCourseMembership } = require('../services/user-course');
const { getUserById } = require('../services/user');
const { getCourseById } = require('../services/course');
const settingsService = require('../services/settings');

const TA_COURSE_ROLE = 'ta';

const COURSE_ROLES = Object.freeze({
  ADMIN: 'admin',
  OWNER: 'owner',
  INSTRUCTOR: 'instructor',
  STAFF: 'staff',
  TA: 'ta',
});

// key -> catalog entry. Entries are the live catalog objects, so a test can
// open a key to another role for its duration (see tests/fixtures/ta-grant.js).
const PERMISSIONS = new Map(catalog.permissions.map((perm) => [perm.key, perm]));

const PERMISSION_KEYS = Object.freeze(catalog.permissions.map((perm) => perm.key));

const userIdOf = (user) => String(user?._id || user?.id || '');

/**
 * Whether a role may ever hold a key. Owners and admins hold every key.
 * @param {string} role - One of COURSE_ROLES
 * @param {string} key - A permission key
 * @returns {boolean}
 */
function isOpenToRole(role, key) {
  if (role === COURSE_ROLES.ADMIN || role === COURSE_ROLES.OWNER) return true;
  const perm = PERMISSIONS.get(key);
  return !!perm && perm.roles.includes(role);
}

/**
 * The key's value for a role before anything stored is applied.
 */
function catalogDefault(role, key) {
  const perm = PERMISSIONS.get(key);
  return !(perm?.defaultOff || []).includes(role);
}

/**
 * Work out a user's staff role in a course:
 *   - app administrators reach every course without a membership;
 *   - nobody else gets a staff role without being a member;
 *   - faculty members are instructors;
 *   - a membership with courseRole 'ta' makes a TA;
 *   - other staff-affiliated members are staff, unless their staff
 *     affiliation came from a TA promotion (then they are a student here).
 * Users with neither faculty nor staff affiliation return null without a
 * membership lookup.
 *
 * @param {Object} user - Authenticated user (req.user)
 * @param {string|ObjectId} courseId
 * @returns {Promise<{role: string|null, membership: Object|null}>}
 */
async function getCourseStaffRole(user, courseId) {
  const none = { role: null, membership: null };
  if (!user || !courseId) return none;

  if (await isAppAdministrator(user)) return { role: COURSE_ROLES.ADMIN, membership: null };

  const userIsFaculty = await isFaculty(user);
  if (!userIsFaculty && !(await isStaff(user))) return none;

  const membership = await getUserCourseMembership(user._id || user.id, courseId);
  if (!membership) return none;
  if (userIsFaculty) return { role: COURSE_ROLES.INSTRUCTOR, membership };
  if (membership.courseRole === TA_COURSE_ROLE) return { role: COURSE_ROLES.TA, membership };

  // The session copy of the user can be stale on this flag; read it fresh.
  const dbUser = await getUserById(user._id || user.id);
  if (dbUser?.staffViaTaPromotion) return { role: null, membership };
  return { role: COURSE_ROLES.STAFF, membership };
}

/**
 * Whether the user owns the course.
 */
async function isCourseOwner(user, courseId) {
  const course = await getCourseById(courseId);
  const userId = userIdOf(user);
  return !!(course?.owner && userId && String(course.owner) === userId);
}

/**
 * The role permissions are judged by: the staff role, with the course owner
 * lifted to 'owner'. A TA is never the owner (only faculty and administrators
 * create courses), so their course is not looked up.
 *
 * @returns {Promise<{role: string|null, membership: Object|null}>}
 */
async function getCoursePermissionRole(user, courseId) {
  if (!user || !courseId) return { role: null, membership: null };
  const staff = await getCourseStaffRole(user, courseId);
  if (staff.role === COURSE_ROLES.ADMIN || staff.role === COURSE_ROLES.TA) return staff;
  if (await isCourseOwner(user, courseId)) return { ...staff, role: COURSE_ROLES.OWNER };
  return staff;
}

// Roles whose permissions can be set per course and per person.
const EDITABLE_ROLES = Object.freeze([COURSE_ROLES.INSTRUCTOR, COURSE_ROLES.STAFF, COURSE_ROLES.TA]);

/**
 * A person's own permission settings, from their membership.
 * @returns {Object}
 */
function personalLayer(role, membership) {
  if (membership?.permissions) return membership.permissions;
  // Written before `permissions` existed; moved across at startup.
  if (role === COURSE_ROLES.TA && membership?.taPermissions) return membership.taPermissions;
  return {};
}

/**
 * The course default for a role, from course settings.
 * @returns {Object}
 */
function roleDefaultLayer(role, settings) {
  return settings?.permissionDefaults?.[role] || {};
}

/**
 * The stored maps that apply to a role, most specific first.
 * @returns {Promise<Object[]>}
 */
async function storedLayers(role, membership, courseId) {
  if (!EDITABLE_ROLES.includes(role)) return [];
  const settings = await settingsService.getSettings(courseId);
  return [personalLayer(role, membership), roleDefaultLayer(role, settings)];
}

const isPlainObject = (value) =>
  !!value && typeof value === 'object' && !Array.isArray(value);

/**
 * A permission map as it may be stored for a role: booleans only, for keys
 * the role can hold. Returns null when the map has anything else, so a
 * caller can refuse it rather than store part of it.
 * @param {string} role - 'instructor', 'staff' or 'ta'
 * @param {*} map
 * @returns {Object|null}
 */
function sanitizePermissionMap(role, map) {
  if (!EDITABLE_ROLES.includes(role) || !isPlainObject(map)) return null;
  const clean = {};
  for (const [key, value] of Object.entries(map)) {
    if (typeof value !== 'boolean' || !isOpenToRole(role, key)) return null;
    clean[key] = value;
  }
  return clean;
}

/**
 * Course defaults as they may be stored: { instructor, staff, ta }, each a
 * valid map for its role. Returns null when anything is wrong.
 * @returns {Object|null}
 */
function sanitizePermissionDefaults(defaults) {
  if (!isPlainObject(defaults)) return null;
  const clean = {};
  for (const [role, map] of Object.entries(defaults)) {
    const cleanMap = sanitizePermissionMap(role, map);
    if (!cleanMap) return null;
    clean[role] = cleanMap;
  }
  return clean;
}

/**
 * Every key resolved for a role from stored maps already loaded.
 * @returns {Object} key -> boolean
 */
function resolveAllPermissions(role, layers = []) {
  const permissions = {};
  for (const key of PERMISSION_KEYS) permissions[key] = resolvePermission(role, key, layers);
  return permissions;
}

/**
 * Pure part of the decision, for a role whose stored maps are already loaded.
 * @param {string|null} role
 * @param {string} key
 * @param {Object[]} layers - Stored maps, most specific first
 * @returns {boolean}
 */
function resolvePermission(role, key, layers = []) {
  if (!role) return false;
  if (!isOpenToRole(role, key)) return false;
  if (role === COURSE_ROLES.ADMIN || role === COURSE_ROLES.OWNER) return true;
  for (const layer of layers) {
    if (layer && typeof layer[key] === 'boolean') return layer[key];
  }
  return catalogDefault(role, key);
}

/**
 * Whether a user may use a permission key in a course. Safe on its own: a
 * user with no staff role in the course is always refused.
 * @param {Object} user - Authenticated user (req.user)
 * @param {string|ObjectId} courseId
 * @param {string} key - One of PERMISSION_KEYS
 * @returns {Promise<boolean>}
 */
async function hasCoursePermission(user, courseId, key) {
  if (!PERMISSIONS.has(key)) return false;
  const { role, membership } = await getCoursePermissionRole(user, courseId);
  if (!role) return false;
  const layers = await storedLayers(role, membership, courseId);
  return resolvePermission(role, key, layers);
}

/**
 * Every key resolved for one user in one course, e.g. for the client.
 * @returns {Promise<{role: string|null, permissions: Object}>}
 */
async function getCoursePermissions(user, courseId) {
  const { role, membership } = await getCoursePermissionRole(user, courseId);
  const layers = role ? await storedLayers(role, membership, courseId) : [];
  return { role, permissions: resolveAllPermissions(role, layers) };
}

// Resolved role and stored maps, cached on the request per course so a
// handler that checks several keys reads the database once. Kept on req, not
// on the user object, so nothing outlives the request.
const REQUEST_CACHE = Symbol('coursePermissions');

function contextFor(req, courseId) {
  const cache = req[REQUEST_CACHE] || (req[REQUEST_CACHE] = new Map());
  const id = String(courseId);
  if (!cache.has(id)) {
    const pending = (async () => {
      const { role, membership } = await getCoursePermissionRole(req.user, courseId);
      const layers = role ? await storedLayers(role, membership, courseId) : [];
      return { role, membership, layers };
    })();
    // A failed lookup is not remembered: the next check tries again.
    pending.catch(() => cache.delete(id));
    cache.set(id, pending);
  }
  return cache.get(id);
}

/**
 * Like hasCoursePermission, for the signed-in user of a request, with the
 * lookups cached on that request.
 * @param {Object} req - Express request (req.user is the user)
 * @param {string|ObjectId} courseId
 * @param {string} key - One of PERMISSION_KEYS
 * @returns {Promise<boolean>}
 */
async function canInCourse(req, courseId, key) {
  if (!PERMISSIONS.has(key) || !req?.user || !courseId) return false;
  const { role, layers } = await contextFor(req, courseId);
  return resolvePermission(role, key, layers);
}

/**
 * The request user's role in a course, cached like canInCourse. Null when they
 * hold no staff role there.
 * @returns {Promise<string|null>}
 */
async function courseRoleFor(req, courseId) {
  if (!req?.user || !courseId) return null;
  return (await contextFor(req, courseId)).role;
}

/**
 * Every key resolved for the request user in one course, cached like
 * canInCourse. This is what the client is sent, so it hides and shows exactly
 * what the API allows.
 * @returns {Promise<{role: string|null, permissions: Object}>}
 */
async function coursePermissionsFor(req, courseId) {
  const { role, layers } = req?.user && courseId
    ? await contextFor(req, courseId)
    : { role: null, layers: [] };
  return { role, permissions: resolveAllPermissions(role, layers) };
}

const REFUSED = "You don't have permission to do this in this course.";

/**
 * Express guard: checks the key and, when refused, sends a 403 and returns
 * false so the caller can bail out:
 *   if (!(await assertCoursePermission(req, res, courseId, 'questionBank'))) return;
 * Covers course membership too: someone with no staff role in the course
 * holds no key, so no separate membership check is needed.
 */
async function assertCoursePermission(req, res, courseId, key, message) {
  if (!(await canInCourse(req, courseId, key))) {
    res.status(403).json({ success: false, error: message || REFUSED });
    return false;
  }
  return true;
}

// Data several pages show. Reading it needs any one of the keys for those
// pages, so a restricted member keeps the reads behind the pages they can
// still open (the dashboard's progress panel reads most of them).
const READ_ACCESS = Object.freeze({
  objectives: Object.freeze(['questionGeneration', 'questionBank', 'quizzes', 'dashboard']),
  questions: Object.freeze(['questionBank', 'questionGeneration', 'quizzes', 'questionFlags', 'dashboard']),
  materials: Object.freeze(['courseMaterials', 'questionGeneration', 'questionBank', 'quizzes', 'dashboard']),
  // Every quiz, unpublished ones and answers included, rather than what a
  // student sees.
  quizzesAsStaff: Object.freeze(['quizzes', 'quizScores']),
  questionExport: Object.freeze(['questionBank', 'quizzes']),
});

/**
 * Whether the request user holds at least one of the keys in a course.
 * @param {Object} req
 * @param {string|ObjectId} courseId
 * @param {string[]} keys
 * @returns {Promise<boolean>}
 */
async function canAnyInCourse(req, courseId, keys) {
  for (const key of keys) {
    if (await canInCourse(req, courseId, key)) return true;
  }
  return false;
}

/**
 * assertCoursePermission for a read that any of several keys allows, such as
 * one of READ_ACCESS.
 */
async function assertAnyCoursePermission(req, res, courseId, keys, message) {
  if (!(await canAnyInCourse(req, courseId, keys))) {
    res.status(403).json({ success: false, error: message || REFUSED });
    return false;
  }
  return true;
}

/**
 * Express middleware form of assertCoursePermission. The course comes from
 * req.params.courseId unless `resolve(req)` returns it (e.g. from a quiz id).
 * A resolver that returns nothing gets a 404.
 */
function requireCoursePermission(key, { resolve } = {}) {
  if (!PERMISSIONS.has(key)) throw new Error(`Unknown course permission: ${key}`);
  return async (req, res, next) => {
    try {
      if (!req.user) {
        return res.status(401).json({ success: false, error: 'Authentication required', authenticated: false });
      }
      const courseId = resolve ? await resolve(req) : req.params.courseId;
      if (!courseId) {
        return res.status(404).json({ success: false, error: 'Not found' });
      }
      if (!(await assertCoursePermission(req, res, courseId, key))) return;
      next();
    } catch (error) {
      next(error);
    }
  };
}

module.exports = {
  COURSE_ROLES,
  TA_COURSE_ROLE,
  PERMISSION_KEYS,
  EDITABLE_ROLES,
  isOpenToRole,
  getCourseStaffRole,
  getCoursePermissionRole,
  isCourseOwner,
  resolvePermission,
  resolveAllPermissions,
  personalLayer,
  roleDefaultLayer,
  sanitizePermissionMap,
  sanitizePermissionDefaults,
  hasCoursePermission,
  getCoursePermissions,
  canInCourse,
  courseRoleFor,
  coursePermissionsFor,
  READ_ACCESS,
  canAnyInCourse,
  assertCoursePermission,
  assertAnyCoursePermission,
  requireCoursePermission,
};
