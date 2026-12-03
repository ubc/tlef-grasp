const {
  getCourseUsers,
  createUserCourse,
  deleteUserCourse,
  isUserInCourse,
  getUserCourseMembership,
  setUserCourseRole,
  setUserCoursePermissions,
  revokePromotedStaffIfNoTaCourses,
  MEMBERSHIP_SOURCES,
} = require('../services/user-course');
const {
  searchUsersNotInCourse,
  getUserById,
  grantPromotedStaffAffiliation,
} = require('../services/user');
const {
  ACCESS_ACTIONS,
  recordCourseAccessEvent,
  getCourseAccessLog,
} = require('../services/course-access-log');
const {
  getSectionsOwnedByUser,
  dropUserCourseSections,
  DROPPED_REASONS,
} = require('../services/course-section');
const { isFaculty } = require('../utils/auth');
const { TA_COURSE_ROLE, hasStaffAccessInCourse, resolveCourseRole } = require('../utils/course-access');
const { getCourseById } = require('../services/course');
const settingsService = require('../services/settings');
const {
  COURSE_ROLES,
  assertCoursePermission,
  canInCourse,
  coursePermissionsFor,
  getCoursePermissionRole,
  personalLayer,
  roleDefaultLayer,
  resolveAllPermissions,
  sanitizePermissionMap,
} = require('../utils/course-permissions');

// Roles an instructor may grant when adding someone by hand (issue #115).
// 'member' is a plain membership: the person's effective course role then
// follows from their affiliation (student, or staff for SAML staff).
const ADD_ROLES = { MEMBER: 'member', TA: 'ta' };
const ADD_ROLE_VALUES = Object.values(ADD_ROLES);

// A search needs enough of an email or name to point at one person.
const SEARCH_MIN_LENGTH = 3;
const SEARCH_RESULT_LIMIT = 10;
const ACCESS_LOG_DEFAULT_LIMIT = 100;

const requesterIdOf = (req) => req.user._id || req.user.id;

/**
 * What a user list may show about a person. A grasp_user document also holds
 * fields no other user may see, such as the Canvas identities in lmsAccounts
 * (SIS user id, login id), so lists send this instead of the document.
 */
function toUserSummary(user) {
  return {
    _id: user._id,
    email: user.email,
    displayName: user.displayName,
    legalName: user.legalName,
    affiliation: user.affiliation,
  };
}

/**
 * The role a user holds in a course with no TA designation: what they fall
 * back to when a TA role is removed, and what a plain "add" grants.
 * @returns {'staff'|'student'}
 */
function baseCourseRole(user) {
  return resolveCourseRole(user, null, false);
}

/**
 * Designate a course member as TA: the membership gains courseRole 'ta' and
 * no permission settings of its own (so the course TA default applies), and
 * the user gains the staff affiliation
 * when they did not already hold it from SAML. Shared by promotion and by
 * adding someone straight in as a TA.
 */
async function applyTaPromotion(userId, courseId, actorId) {
  await setUserCourseRole(userId, courseId, TA_COURSE_ROLE, { changedBy: actorId });
  // Settings made for their previous role do not carry over.
  await setUserCoursePermissions(userId, courseId, null);
  await grantPromotedStaffAffiliation(userId);
}

/**
 * Take the TA designation away. The staff affiliation granted by a promotion
 * is only revoked once the user holds no TA role in any course; SAML-granted
 * staff affiliations are never touched (they carry no promotion marker).
 * When the membership itself has just been deleted there is no role left to
 * clear, only the affiliation to reconsider.
 * @returns {Promise<Object|null>} The target user document
 */
async function applyTaDemotion(userId, courseId, actorId, { membershipRemoved = false } = {}) {
  if (!membershipRemoved) {
    await setUserCourseRole(userId, courseId, null, { changedBy: actorId });
    // Settings made for the TA role do not carry over.
    await setUserCoursePermissions(userId, courseId, null);
  }

  return revokePromotedStaffIfNoTaCourses(userId);
}

/**
 * Shared guard for TA promotion/demotion: the requester needs manageTaRoles
 * in the course, and may not target themselves.
 * Returns the target's membership doc, or null after sending the error.
 */
async function assertCanManageCourseRoles(req, res, courseId, targetUserId) {
  if (!(await assertCoursePermission(req, res, courseId, 'manageTaRoles'))) return null;
  const requesterId = requesterIdOf(req);

  if (!targetUserId) {
    res.status(400).json({ success: false, error: "userId is required" });
    return null;
  }

  if (String(requesterId) === String(targetUserId)) {
    res.status(400).json({
      success: false,
      error: "You cannot change your own course role",
    });
    return null;
  }

  const membership = await getUserCourseMembership(targetUserId, courseId);
  if (!membership) {
    res.status(404).json({ success: false, error: "User is not in this course" });
    return null;
  }

  return membership;
}

/**
 * POST /api/users/course/:courseId/promote
 * Designate a course member as TA: the membership gains courseRole 'ta' and
 * the user gains the staff affiliation (keeping student) unless SAML already
 * gave them one. Takes effect on the member's next request. Instructors cannot
 * be made TAs — they already outrank one, and touching their affiliations
 * could not be undone safely. Anyone else may hold the role, including staff
 * whose Workday affiliation is not a reliable signal of TA work.
 */
const promoteUserToTaHandler = async (req, res) => {
  try {
    const { courseId } = req.params;
    const { userId } = req.body || {};

    const membership = await assertCanManageCourseRoles(req, res, courseId, userId);
    if (!membership) return;

    if (membership.courseRole === TA_COURSE_ROLE) {
      return res.status(409).json({
        success: false,
        error: "User is already a TA in this course",
      });
    }

    const targetUser = await getUserById(userId);
    if (!targetUser) {
      return res.status(404).json({ success: false, error: "User not found" });
    }

    if (await isFaculty(targetUser)) {
      return res.status(400).json({
        success: false,
        error: "Instructors cannot be made TAs",
      });
    }

    const actorId = requesterIdOf(req);
    await applyTaPromotion(userId, courseId, actorId);
    await recordCourseAccessEvent({
      courseId,
      targetUserId: userId,
      actorUserId: actorId,
      action: ACCESS_ACTIONS.PROMOTED,
      role: TA_COURSE_ROLE,
    });

    res.json({
      success: true,
      message: "User promoted to TA. The change applies right away.",
    });
  } catch (error) {
    console.error("Error promoting user to TA:", error);
    res.status(500).json({ success: false, error: "Failed to promote user to TA" });
  }
};

/**
 * POST /api/users/course/:courseId/demote
 * Remove the TA designation in this course. A promoted student returns to
 * being a student; SAML staff return to ordinary course staff. The staff
 * affiliation granted by promotion is only revoked once the user holds no TA
 * role in any course; SAML-granted staff affiliations are never touched.
 */
const demoteTaToStudentHandler = async (req, res) => {
  try {
    const { courseId } = req.params;
    const { userId } = req.body || {};

    const membership = await assertCanManageCourseRoles(req, res, courseId, userId);
    if (!membership) return;

    if (membership.courseRole !== TA_COURSE_ROLE) {
      return res.status(400).json({
        success: false,
        error: "User is not a TA in this course",
      });
    }

    const actorId = requesterIdOf(req);
    const targetUser = await applyTaDemotion(userId, courseId, actorId);
    const revertedTo = targetUser ? baseCourseRole(targetUser) : 'student';
    await recordCourseAccessEvent({
      courseId,
      targetUserId: userId,
      actorUserId: actorId,
      action: ACCESS_ACTIONS.DEMOTED,
      role: revertedTo,
    });

    res.json({
      success: true,
      message:
        revertedTo === 'staff'
          ? "TA role removed. They remain course staff; the change applies right away."
          : "TA demoted to student. The change applies right away.",
      role: revertedTo,
    });
  } catch (error) {
    console.error("Error demoting TA to student:", error);
    res.status(500).json({ success: false, error: "Failed to demote TA" });
  }
};

/**
 * PUT /api/users/course/:courseId/permissions
 * Replace one member's own permission settings: { userId, permissions }, where
 * `permissions` holds only the keys set differently from the course default
 * for their role (an empty map goes back to the defaults). TAs can be set by
 * anyone holding manageTaRoles; instructors and staff only by someone holding
 * managePermissions (the owner, by default), so co-instructors cannot widen
 * each other. Nobody sets their own, and the owner and app administrators
 * always hold everything. Takes effect on the member's next request.
 */
const updateMemberPermissionsHandler = async (req, res) => {
  try {
    const { courseId } = req.params;
    const { userId, permissions } = req.body || {};

    // Someone who can set nobody's permissions learns nothing about the target.
    const canSetTas = await canInCourse(req, courseId, 'manageTaRoles');
    const canSetStaff = await canInCourse(req, courseId, 'managePermissions');
    if (!canSetTas && !canSetStaff) {
      return assertCoursePermission(req, res, courseId, 'managePermissions');
    }
    if (!userId) {
      return res.status(400).json({ success: false, error: "userId is required" });
    }
    if (String(requesterIdOf(req)) === String(userId)) {
      return res.status(400).json({ success: false, error: "You cannot change your own permissions" });
    }

    const membership = await getUserCourseMembership(userId, courseId);
    if (!membership) {
      return res.status(404).json({ success: false, error: "User is not in this course" });
    }
    const target = await getUserById(userId);
    const { role } = await getCoursePermissionRole(target || { _id: userId }, courseId);
    if (role === COURSE_ROLES.OWNER || role === COURSE_ROLES.ADMIN) {
      return res.status(400).json({
        success: false,
        error: "The course owner and app administrators always have every permission",
      });
    }
    if (!role) {
      return res.status(400).json({ success: false, error: "User is not course staff" });
    }
    if (!(role === COURSE_ROLES.TA ? canSetTas : canSetStaff)) {
      return assertCoursePermission(
        req, res, courseId,
        role === COURSE_ROLES.TA ? 'manageTaRoles' : 'managePermissions'
      );
    }

    const overrides = sanitizePermissionMap(role, permissions);
    if (!overrides) {
      return res.status(400).json({
        success: false,
        error: "permissions must map keys this person's role can hold to true or false",
      });
    }

    await setUserCoursePermissions(userId, courseId, overrides);
    await recordCourseAccessEvent({
      courseId,
      targetUserId: userId,
      actorUserId: requesterIdOf(req),
      action: ACCESS_ACTIONS.PERMISSIONS_UPDATED,
      role,
      details: { permissions: overrides },
    });

    const settings = await settingsService.getSettings(courseId);
    res.json({
      success: true,
      message: "Permissions updated",
      overrides,
      permissions: resolveAllPermissions(role, [overrides, roleDefaultLayer(role, settings)]),
    });
  } catch (error) {
    console.error("Error updating member permissions:", error);
    res.status(500).json({ success: false, error: "Failed to update permissions" });
  }
};

/**
 * What the signed-in user can do in one course, for the client to hide and
 * show pages and actions. `permissions` holds every catalogue key, resolved by
 * the same code the API checks with. `courseRole` is the role those keys were
 * judged by ('admin', 'owner', 'instructor', 'staff', 'ta' or null); `role` is
 * the display role the client has always used ('faculty', 'ta', 'staff' or
 * 'student'). Promoted TAs are staff only where their membership carries
 * courseRole "ta"; in their other courses they remain students.
 */
const getCourseAccessHandler = async (req, res) => {
  try {
    const { courseId } = req.params;
    const userId = req.user?._id || req.user?.id;
    if (!userId) {
      return res.status(401).json({ success: false, error: "User not authenticated" });
    }

    const { role: courseRole, permissions } = await coursePermissionsFor(req, courseId);
    const membership = await getUserCourseMembership(userId, courseId);
    // App administrators reach every course, member or not.
    if (!membership && courseRole !== COURSE_ROLES.ADMIN) {
      return res.status(403).json({ success: false, error: "User is not in course" });
    }

    const hasStaffAccess = courseRole !== null;
    const displayRole = hasStaffAccess
      ? resolveCourseRole(req.user, membership, await isFaculty(req.user))
      : "student";
    // An administrator with no faculty or staff affiliation still runs the
    // course as staff, not as a student.
    const role = hasStaffAccess && displayRole === "student" ? "staff" : displayRole;

    return res.json({ success: true, hasStaffAccess, role, courseRole, permissions });
  } catch (error) {
    console.error("Error resolving course access:", error);
    return res.status(500).json({ success: false, error: "Failed to resolve course access" });
  }
};

const getCourseUsersHandler = async (req, res) => {
  try {
    const { courseId } = req.params;
    const userId = req.user._id || req.user.id;

    if (!userId) {
      console.error("User not authenticated: the session user has no id");
      return res.status(401).json({ 
        success: false,
        error: "User not authenticated" 
      });
    }

    console.log("Checking if user is in course:", { userId, courseId, userIdType: typeof userId, courseIdType: typeof courseId });

    // Faculty, genuine staff and TAs of this course. A promoted TA holds no
    // role in any other course, so gets nothing there.
    if (!(await assertCoursePermission(req, res, courseId, 'users'))) return;

    console.log("Fetching course users for courseId:", courseId);
    const courseUsers = await getCourseUsers(courseId);
    console.log("Found", courseUsers.length, "users in course");

    // Scope student visibility by section ownership: every instructor — the
    // course owner included — only sees students enrolled in a section they own.
    // Faculty/staff (course-level members, not bound to a section) stay visible
    // to all instructors.
    const ownedSections = await getSectionsOwnedByUser(courseId, req.user._id || req.user.id);
    const ownedSectionIds = new Set(ownedSections.map((s) => s.sectionId));

    // Staff rows carry their permission settings for the Users page editor.
    const [course, settings] = await Promise.all([
      getCourseById(courseId),
      settingsService.getSettings(courseId),
    ]);
    const ownerId = course?.owner ? String(course.owner) : null;
    const permissionRoleOf = (memberId, courseRole) => {
      if (courseRole === "faculty") {
        return String(memberId) === ownerId ? COURSE_ROLES.OWNER : COURSE_ROLES.INSTRUCTOR;
      }
      return courseRole === "ta" ? COURSE_ROLES.TA : COURSE_ROLES.STAFF;
    };

    const users = [];
    for (const courseUser of courseUsers) {
      // The full user document is only for the role checks below. Rows carry
      // the fields getCourseUsers projects, never the document itself, so a
      // TA cannot read another member's Canvas identities (lmsAccounts).
      const { user, ...member } = courseUser;
      const userDoc = user || courseUser;
      const userIsFaculty = await isFaculty(userDoc);
      const courseRole = resolveCourseRole(userDoc, courseUser, userIsFaculty);

      // Instructors, TAs, and genuine staff are course-level members and
      // visible to every instructor. Their rows carry the role permissions are
      // judged by, their own settings and the result, so the Users page can
      // show and edit them. TA rows also carry the role they revert to if the
      // designation is removed.
      if (courseRole !== "student") {
        const { permissions: _stored, taPermissions: _legacy, ...visible } = member;
        const permissionRole = permissionRoleOf(courseUser.userId, courseRole);
        const overrides = personalLayer(permissionRole, courseUser);
        const roleDefaults = roleDefaultLayer(permissionRole, settings);
        const row = {
          ...visible,
          courseRole,
          permissionRole,
          permissionOverrides: overrides,
          // What they would get with no settings of their own.
          defaultPermissions: resolveAllPermissions(permissionRole, [roleDefaults]),
          permissions: resolveAllPermissions(permissionRole, [overrides, roleDefaults]),
        };
        if (courseRole === "ta") row.baseRole = baseCourseRole(userDoc);
        users.push(row);
        continue;
      }

      // Manually added students were let in by an instructor, not by a section
      // roster, so they have no section to be scoped by: every instructor sees
      // them, the same as the course-level members above. Otherwise a guest
      // added by one co-instructor would be invisible — and unrevokable — to
      // the others.
      if (courseUser.source === MEMBERSHIP_SOURCES.MANUAL) {
        users.push({ ...member, courseRole });
        continue;
      }

      // Only surface the student in (and limited to) the sections this instructor owns.
      const studentOwnedSections = (courseUser.sections || []).filter((id) =>
        ownedSectionIds.has(id)
      );
      if (studentOwnedSections.length > 0) {
        users.push({ ...member, sections: studentOwnedSections, courseRole });
      }
    }

    res.json({
      success: true,
      users,
    });
  } catch (error) {
    console.error("Error fetching course users:", error);
    console.error("Error stack:", error.stack);
    res.status(500).json({ 
      success: false,
      error: "Failed to fetch course users",
      details: error.message 
    });
  }
};

/**
 * GET /api/users/search/not-in-course/:courseId?q=
 * Find accounts to add by hand (issue #115). Search-only: the instructor
 * types an email or name and gets at most a handful of non-member matches —
 * never a browsable list of every GRASP account. Instructor accounts are
 * left out; they join a course with its invite code, as before.
 */
const searchUsersNotInCourseHandler = async (req, res) => {
  try {
    const { courseId } = req.params;
    const query = typeof req.query.q === 'string' ? req.query.q.trim() : '';

    if (!(await assertCoursePermission(req, res, courseId, 'manageRoster'))) return;

    if (query.length < SEARCH_MIN_LENGTH) {
      return res.status(400).json({
        success: false,
        error: `Enter at least ${SEARCH_MIN_LENGTH} characters of an email or name`,
      });
    }

    const matches = await searchUsersNotInCourse(courseId, query, { limit: SEARCH_RESULT_LIMIT });
    const users = [];
    for (const user of matches) {
      if (await isFaculty(user)) continue;
      users.push({
        ...toUserSummary(user),
        role: baseCourseRole(user),
        courseCount: user.courseCount || 0,
      });
    }

    res.json({ success: true, users });
  } catch (error) {
    console.error("Error searching users not in course:", error);
    res.status(500).json({ success: false, error: "Failed to search users" });
  }
};

/**
 * POST /api/users/course/:courseId/add
 * Grant course access to an account by hand. Body: { userId, role } where
 * role is 'member' (default — effective role follows their affiliation) or
 * 'ta'. The membership records who granted it and when, and the grant is
 * appended to the course access log (issue #115).
 */
const addUserToCourseHandler = async (req, res) => {
  try {
    const { courseId } = req.params;
    const { userId, role = ADD_ROLES.MEMBER } = req.body || {};

    if (!(await assertCoursePermission(req, res, courseId, 'manageRoster'))) return;
    const actorId = requesterIdOf(req);

    if (!userId) {
      return res.status(400).json({
        success: false,
        error: "userId is required"
      });
    }

    if (!ADD_ROLE_VALUES.includes(role)) {
      return res.status(400).json({
        success: false,
        error: `role must be one of: ${ADD_ROLE_VALUES.join(', ')}`,
      });
    }

    // Check if user is already in course
    if (await isUserInCourse(userId, courseId)) {
      return res.status(409).json({ 
        success: false,
        error: "User is already in this course" 
      });
    }

    const targetUser = await getUserById(userId);
    if (!targetUser) {
      return res.status(404).json({ success: false, error: "User not found" });
    }

    // Instructors are course-level peers, not guests: they join with the
    // course invite code, and only the owner can remove them again.
    if (await isFaculty(targetUser)) {
      return res.status(400).json({
        success: false,
        error: "Instructors join a course with its invite code",
      });
    }

    await createUserCourse(userId, courseId, {
      source: MEMBERSHIP_SOURCES.MANUAL,
      addedBy: actorId,
    });

    const asTa = role === ADD_ROLES.TA;
    if (asTa) {
      await applyTaPromotion(userId, courseId, actorId);
    }

    const grantedRole = asTa ? TA_COURSE_ROLE : baseCourseRole(targetUser);
    await recordCourseAccessEvent({
      courseId,
      targetUserId: userId,
      actorUserId: actorId,
      action: ACCESS_ACTIONS.ADDED,
      role: grantedRole,
    });

    res.json({
      success: true,
      message: asTa
        ? "User added to the course as a TA. TA access applies right away."
        : "User added to course successfully",
      role: grantedRole,
    });
  } catch (error) {
    console.error("Error adding user to course:", error);
    res.status(500).json({ 
      success: false,
      error: "Failed to add user to course" 
    });
  }
};

const removeUserFromCourseHandler = async (req, res) => {
  try {
    const { courseId, userId } = req.params;

    if (!(await assertCoursePermission(req, res, courseId, 'manageRoster'))) return;

    // Prevent removing yourself from the course
    const currentUserId = String(req.user.id || req.user._id);
    const targetUserId = String(userId);
    if (currentUserId === targetUserId) {
      return res.status(400).json({ 
        success: false,
        error: "Cannot remove yourself from the course" 
      });
    }

    // Check if user is in course
    if (!(await isUserInCourse(userId, courseId))) {
      return res.status(404).json({
        success: false,
        error: "User is not in this course"
      });
    }

    // Only the course owner (or an app administrator) may remove another
    // instructor; co-instructors can only remove non-instructor users.
    const targetUser = await getUserById(userId);
    const targetIsFaculty = targetUser ? await isFaculty(targetUser) : false;
    if (
      targetIsFaculty &&
      !(await assertCoursePermission(req, res, courseId, 'removeInstructors', "Only the course owner can remove other instructors"))
    ) return;

    // Read the membership before it goes: the audit entry records the role
    // being revoked, and a TA's promoted affiliation has to be reconsidered.
    const membership = await getUserCourseMembership(userId, courseId);
    const heldRole = targetUser
      ? resolveCourseRole(targetUser, membership, targetIsFaculty)
      : null;

    // Soft-drop their section enrollments first: a leftover active section
    // row would otherwise keep granting quiz access after the membership is
    // gone. Done before the delete so a failure leaves them fully in the
    // course (and the removal retryable) rather than half removed.
    await dropUserCourseSections(userId, courseId, {
      reason: DROPPED_REASONS.REMOVED_FROM_COURSE,
      droppedBy: currentUserId,
    });

    // Remove user from course
    const result = await deleteUserCourse(userId, courseId);

    // Removing a TA is a revocation too: without this, the staff affiliation
    // granted by their promotion would outlive the course it was granted for.
    if (membership?.courseRole === TA_COURSE_ROLE) {
      await applyTaDemotion(userId, courseId, currentUserId, { membershipRemoved: true });
    }

    await recordCourseAccessEvent({
      courseId,
      targetUserId: userId,
      actorUserId: currentUserId,
      action: ACCESS_ACTIONS.REMOVED,
      role: heldRole,
    });

    res.json({
      success: true,
      message: "User removed from course successfully",
      deletedCount: result.deletedCount,
    });
  } catch (error) {
    console.error("Error removing user from course:", error);
    res.status(500).json({ 
      success: false,
      error: "Failed to remove user from course" 
    });
  }
};

/**
 * GET /api/users/course/:courseId/access-log?limit=
 * Newest-first record of who granted, changed, or revoked access in this
 * course. Instructors only — it is the evidence behind every manual grant.
 */
const getCourseAccessLogHandler = async (req, res) => {
  try {
    const { courseId } = req.params;

    if (!(await assertCoursePermission(req, res, courseId, 'accessLog'))) return;

    const requested = parseInt(req.query.limit, 10);
    const limit = Number.isFinite(requested) && requested > 0
      ? requested
      : ACCESS_LOG_DEFAULT_LIMIT;

    const events = await getCourseAccessLog(courseId, { limit });
    res.json({ success: true, events });
  } catch (error) {
    console.error("Error fetching course access log:", error);
    res.status(500).json({ success: false, error: "Failed to fetch access history" });
  }
};

module.exports = {
  ADD_ROLES,
  getCourseAccessHandler,
  getCourseUsersHandler,
  searchUsersNotInCourseHandler,
  addUserToCourseHandler,
  removeUserFromCourseHandler,
  promoteUserToTaHandler,
  demoteTaToStudentHandler,
  updateMemberPermissionsHandler,
  getCourseAccessLogHandler,
};
