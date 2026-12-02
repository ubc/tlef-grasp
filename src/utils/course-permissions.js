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
 *      otherwise                    → the person's override, else the course
 *                                     default for the role, else on
 *
 * Where the stored maps live today (no data has moved):
 *   - instructor and staff course defaults: course settings
 *     `coInstructorPermissions`, which the owner edits in Settings.
 *   - TA per-person overrides: the membership's `taPermissions`.
 * In both, only an explicit `false` turns a key off.
 *
 * The older helpers (hasStaffAccessInCourse, hasCoInstructorPermission,
 * hasTaPermission, isCourseManager) are thin wrappers over this module.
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
 * Work out a user's staff role in a course. Mirrors, step for step, the rules
 * hasStaffAccessInCourse has always applied:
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

/**
 * The stored maps that apply to a role, most specific first.
 * @returns {Promise<Object[]>}
 */
async function storedLayers(role, membership, courseId) {
  if (role === COURSE_ROLES.TA) {
    return [membership?.taPermissions || {}];
  }
  if (role === COURSE_ROLES.INSTRUCTOR || role === COURSE_ROLES.STAFF) {
    const settings = await settingsService.getSettings(courseId);
    return [settings?.coInstructorPermissions || {}];
  }
  return [];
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
  const permissions = {};
  for (const key of PERMISSION_KEYS) permissions[key] = resolvePermission(role, key, layers);
  return { role, permissions };
}

/**
 * Express guard: checks the key and, when refused, sends a 403 and returns
 * false so the caller can bail out:
 *   if (!(await assertCoursePermission(req, res, courseId, 'questionBank'))) return;
 */
async function assertCoursePermission(req, res, courseId, key, message) {
  const allowed = await hasCoursePermission(req.user, courseId, key);
  if (!allowed) {
    res.status(403).json({
      success: false,
      error: message || "You don't have permission to do this in this course.",
    });
    return false;
  }
  return true;
}

module.exports = {
  COURSE_ROLES,
  TA_COURSE_ROLE,
  PERMISSION_KEYS,
  isOpenToRole,
  getCourseStaffRole,
  getCoursePermissionRole,
  isCourseOwner,
  resolvePermission,
  hasCoursePermission,
  getCoursePermissions,
  assertCoursePermission,
};
