/**
 * Co-instructor permission checks (backend).
 *
 * Thin wrappers over utils/course-permissions.js, which decides every course
 * permission for every role (issue #80). The co-instructor map the owner edits
 * in Settings (course settings `coInstructorPermissions`) is the course
 * default for instructors and staff there; owners and app administrators are
 * never restricted, and TAs are judged by their own map instead.
 *
 * New code should call hasCoursePermission / assertCoursePermission directly.
 */

const { isAppAdministrator } = require('./auth');
const { hasCoursePermission, isCourseOwner } = require('./course-permissions');

const PERMISSION_KEYS = {
  COURSE_MATERIALS: 'courseMaterials',
  QUESTION_GENERATION: 'questionGeneration',
  QUESTION_BANK: 'questionBank',
  CREATE_QUIZ: 'createQuiz',
  SETTINGS: 'settings',
};

/**
 * Resolve whether a user may use a gated feature in a course.
 * @param {Object} user - The authenticated user (req.user).
 * @param {string} courseId - The course the action targets.
 * @param {string} key - One of PERMISSION_KEYS.
 * @returns {Promise<boolean>}
 */
async function hasCoInstructorPermission(user, courseId, key) {
  return hasCoursePermission(user, courseId, key);
}

/**
 * True only for the people who manage a course: the owner and app
 * administrators. Used to protect owner-only settings (e.g. who may change the
 * co-instructor permission map itself).
 * @returns {Promise<boolean>}
 */
async function isCourseManager(user, courseId) {
  if (!user || !courseId) return false;
  if (await isAppAdministrator(user)) return true;
  return isCourseOwner(user, courseId);
}

/**
 * Express guard: verifies the permission and, when denied, sends a 403 and
 * returns false so the caller can bail out:
 *   if (!(await assertCoInstructorPermission(req, res, courseId, KEY))) return;
 */
async function assertCoInstructorPermission(req, res, courseId, key) {
  const allowed = await hasCoInstructorPermission(req.user, courseId, key);
  if (!allowed) {
    res.status(403).json({
      error: "You don't have permission to perform this action in this course.",
    });
    return false;
  }
  return true;
}

module.exports = {
  PERMISSION_KEYS,
  hasCoInstructorPermission,
  isCourseManager,
  assertCoInstructorPermission,
};
