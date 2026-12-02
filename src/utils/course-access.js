/**
 * Course-scoped staff/TA access resolution.
 *
 * GRASP's global roles come from the affiliation array (faculty > staff >
 * student). A TA is a student who was promoted by an instructor: they keep
 * the 'student' affiliation, gain 'staff' (so the staff-tier route mounts in
 * server.js admit them), and their course membership document records
 * courseRole: 'ta'. The staffViaTaPromotion flag on the user document marks
 * that the staff affiliation was granted by a promotion rather than by SAML.
 *
 * Staff-level access is course-scoped: a promoted TA only acts as staff in
 * courses where their membership says 'ta'. In every other course they are a
 * regular student. Genuine SAML staff keep staff access in any course they
 * belong to, as before. Faculty, too, act only in courses they are members
 * of; app administrators are the one exception and reach every course. Role
 * changes are written to the database and apply on
 * the affected user's next request: the session holds only the user's id, and
 * req.user is loaded fresh each time (middleware/session-user.js).
 */

const { parseAffiliations } = require('./auth');
const { TA_COURSE_ROLE, getCourseStaffRole } = require('./course-permissions');

/**
 * Whether the user may exercise staff-level powers (upload materials,
 * generate objectives/questions, edit drafts) inside a specific course.
 * App administrators always may. Everyone else must be a member of the course:
 * faculty members may, staff-affiliated members may, and promoted TAs
 * additionally need the 'ta' course role on that membership. The rules live
 * in getCourseStaffRole (utils/course-permissions.js).
 * @param {Object} user - Authenticated user (req.user)
 * @param {string|ObjectId} courseId - Course the action targets
 * @returns {Promise<boolean>}
 */
async function hasStaffAccessInCourse(user, courseId) {
  const { role } = await getCourseStaffRole(user, courseId);
  return role !== null;
}

/**
 * Resolve the role a user effectively holds within one course, for display
 * and for scoping decisions on the Users page.
 * @param {Object} user - User document (needs affiliation, staffViaTaPromotion)
 * @param {Object|null} membership - The user's membership doc for the course
 * @param {boolean} userIsFaculty - Pre-computed isFaculty(user) result
 * @returns {'faculty'|'ta'|'staff'|'student'}
 */
function resolveCourseRole(user, membership, userIsFaculty) {
  if (userIsFaculty) return 'faculty';
  if (membership?.courseRole === TA_COURSE_ROLE) return 'ta';

  const affiliations = parseAffiliations(user);
  if (affiliations.includes('staff')) {
    // A promoted TA outside their TA course is just a student there.
    return user?.staffViaTaPromotion ? 'student' : 'staff';
  }
  return 'student';
}

module.exports = {
  TA_COURSE_ROLE,
  hasStaffAccessInCourse,
  resolveCourseRole,
};
