/**
 * The role someone is shown as in one course: 'faculty', 'ta', 'staff' or
 * 'student'. For rosters, grade exports and analytics; what anyone may do is
 * decided in utils/course-permissions.js.
 *
 * A TA is a student who was promoted by an instructor: they keep the
 * 'student' affiliation, gain 'staff' (so the staff-tier route mounts in
 * server.js admit them), and their course membership records courseRole 'ta'.
 * The staffViaTaPromotion flag on the user document marks that the staff
 * affiliation came from a promotion rather than from SAML; such a user is a
 * student in every course where they are not a TA.
 */

const { parseAffiliations } = require('./auth');
const { TA_COURSE_ROLE } = require('./course-permissions');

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
  resolveCourseRole,
};
