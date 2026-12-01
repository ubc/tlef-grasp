const crypto = require('crypto');
const {
  createCourse,
  updateCourseNickname,
  MAX_NICKNAME_LENGTH,
  getCourseById,
  getCourseByCode,
  findAvailableCourseCode,
  getCourseByEnrollmentCode,
  listCoursesForEnrollment,
  updateCourseEnrollmentCode,
  archiveCourse,
  unarchiveCourse,
  listArchivedCoursesForOwner,
} = require('../services/course');

const { createUserCourse, getUserCourses, setUserCourseOrder, isUserInCourse, getCourseUsers, MEMBERSHIP_SOURCES } = require('../services/user-course');
const { upsertCourseSection, transferSectionOwner, getCourseSections, upsertUserCourseSection, getUserCourseSections, getSectionStudents, getSectionsByOwner, getSectionsForViewer } = require('../services/course-section');
const materialService = require('../services/material');
const questionService = require('../services/question');
const { isFaculty, canUseEnrollmentCode } = require('../utils/auth');
const { hasStaffAccessInCourse } = require('../utils/course-access');
const { assertCoInstructorPermission, isCourseManager, PERMISSION_KEYS } = require('../utils/co-instructor-permissions');
const { assertTaPermission, TA_PERMISSION_KEYS } = require('../utils/ta-permissions');

// Enrollment-code flows (browsing courses, joining with an invite code) are for
// faculty, app administrators and SAML staff — not students, and not promoted
// TAs, who are students outside their TA course (see utils/auth).
const { createOrUpdateUser, getUserByPuid, updateUserLegalName } = require('../services/user');
const ubcApiService = require('../services/ubcApiService');
const { isCanvasConfigured } = require('../lms/canvas');
const { buildCourseCode, campusDisplaySuffix } = require('../utils/slug');

const COURSE_ACCESS_CODE_LENGTH = 12;
const COURSE_ACCESS_CHARS =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

function generateCourseAccessCode(length = COURSE_ACCESS_CODE_LENGTH) {
  const bytes = crypto.randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i++) {
    out += COURSE_ACCESS_CHARS[bytes[i] % COURSE_ACCESS_CHARS.length];
  }
  return out;
}

function timingSafeEqualString(a, b) {
  const bufA = Buffer.from(String(a), 'utf8');
  const bufB = Buffer.from(String(b), 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function omitCourseAccess(course) {
  if (!course) return course;
  const { courseAccess, ...rest } = course;
  return rest;
}

async function listCourseInstructors(courseId) {
  const members = await getCourseUsers(courseId);
  const instructors = [];
  for (const m of members) {
    if (await isFaculty(m.user)) {
      const name = m.displayName || m.user?.displayName;
      if (name) instructors.push(name);
    }
  }
  return instructors;
}

const getMyCourses = async (req, res) => {
  try {
    const userId = req.user._id || req.user.id;
    const userCourses = await getUserCourses(userId);
    const courses = userCourses.map((c) => omitCourseAccess(c.course));
    res.json({ success: true, courses });
  } catch (error) {
    console.error("Error getting user courses:", error);
    res.status(500).json({ error: "Failed to retrieve courses" });
  }
};

/**
 * Set or clear a course's nickname — the label that tells two shells of the
 * same course apart in the switcher.
 *
 * Owner-only (isCourseManager also admits app administrators). It is not a
 * co-instructor permission: the nickname is course-wide and every student sees
 * it, so it belongs to whoever owns the course rather than to anyone with a
 * write bit in it.
 */
const updateCourseNicknameHandler = async (req, res) => {
  try {
    const { courseId } = req.params;
    const { nickname } = req.body || {};

    if (nickname !== undefined && nickname !== null && typeof nickname !== 'string') {
      return res.status(400).json({ error: "Nickname must be a string" });
    }

    const course = await getCourseById(courseId);
    if (!course) return res.status(404).json({ error: "Course not found" });

    if (!(await isCourseManager(req.user, courseId))) {
      return res.status(403).json({ error: "Only the course owner can rename a course" });
    }

    const stored = await updateCourseNickname(courseId, nickname);
    res.json({ success: true, nickname: stored, maxLength: MAX_NICKNAME_LENGTH });
  } catch (error) {
    console.error("Error updating course nickname:", error);
    res.status(500).json({ error: "Failed to update course nickname" });
  }
};

/**
 * Reorder the caller's own course switcher. The client posts the full ordered
 * list of course ids; positions are stored on the caller's memberships, so one
 * instructor's ordering never moves anyone else's list.
 */
const reorderMyCoursesHandler = async (req, res) => {
  try {
    const { courseIds } = req.body || {};

    if (!Array.isArray(courseIds)) {
      return res.status(400).json({ error: "courseIds must be an array" });
    }
    if (!courseIds.every((id) => typeof id === 'string' && id)) {
      return res.status(400).json({ error: "courseIds must be an array of course ids" });
    }

    const userId = req.user._id || req.user.id;
    const reordered = await setUserCourseOrder(userId, courseIds);
    res.json({ success: true, reordered });
  } catch (error) {
    console.error("Error reordering courses:", error);
    res.status(500).json({ error: "Failed to reorder courses" });
  }
};

const getCourseByIdHandler = async (req, res) => {
  try {
    const { courseId } = req.params;
    const course = await getCourseById(courseId);
    if (!course) return res.status(404).json({ error: "Course not found" });
    res.json({ success: true, course: omitCourseAccess(course) });
  } catch (error) {
    console.error("Error getting course:", error);
    res.status(500).json({ error: "Failed to retrieve course" });
  }
};

// Materials carry the full extracted text of every upload (fileContent) and the
// generated outline, so this is staff-only in the course — the /api/courses mount
// admits students, and without this check any authenticated user could read any
// course's material by id.
const getCourseMaterials = async (req, res) => {
  try {
    const { courseId } = req.params;
    const course = await getCourseById(courseId);
    if (!course) return res.status(404).json({ error: "Course not found" });
    if (!(await hasStaffAccessInCourse(req.user, courseId))) {
      return res.status(403).json({ error: "User is not in course" });
    }
    const materials = await materialService.getCourseMaterials(courseId);
    res.json({ success: true, materials });
  } catch (error) {
    console.error("Error getting course materials:", error);
    res.status(500).json({ error: "Failed to retrieve course materials" });
  }
};

// Returns whole question documents, correct answers and all (correctAnswer,
// per-option feedback, acceptableAnswers, openEndedSampleAnswer,
// openEndedGradingCriteria, calculationFormula). Staff-only in the course: this
// route is mounted for students, so an unguarded read here is an answer key.
const getCourseQuestions = async (req, res) => {
  try {
    const { courseId } = req.params;
    const course = await getCourseById(courseId);
    if (!course) return res.status(404).json({ error: "Course not found" });
    if (!(await hasStaffAccessInCourse(req.user, courseId))) {
      return res.status(403).json({ error: "User is not in course" });
    }
    const questions = await questionService.getQuestions(courseId);
    res.json({ success: true, questions });
  } catch (error) {
    console.error("Error getting course questions:", error);
    res.status(500).json({ error: "Failed to retrieve course questions" });
  }
};

// Writes a material row into the course, so it needs the same gates as
// POST /api/material/save: staff access in the course plus the course-materials
// capability for co-instructors and TAs.
const addCourseMaterial = async (req, res) => {
  try {
    const { courseId } = req.params;
    const { title, type, sourceId, fileContent, fileSize } = req.body;
    if (!title || !type) return res.status(400).json({ error: "Title and type are required" });

    const course = await getCourseById(courseId);
    if (!course) return res.status(404).json({ error: "Course not found" });

    if (!(await hasStaffAccessInCourse(req.user, courseId))) {
      return res.status(403).json({ error: "User is not in course" });
    }
    if (!(await assertCoInstructorPermission(req, res, courseId, PERMISSION_KEYS.COURSE_MATERIALS))) return;
    if (!(await assertTaPermission(req, res, courseId, TA_PERMISSION_KEYS.COURSE_MATERIALS))) return;

    const materialSourceId = sourceId || `m${Date.now()}`;
    await materialService.saveMaterial(materialSourceId, courseId, {
      fileType: type,
      fileSize: fileSize || 0,
      fileContent,
      documentTitle: title,
    });
    const newMaterial = await materialService.getMaterialBySourceId(materialSourceId);
    res.json({ success: true, message: "Material added successfully", material: newMaterial });
  } catch (error) {
    console.error("Error adding course material:", error);
    res.status(500).json({ error: "Failed to add course material" });
  }
};

/**
 * Re-fetch the chosen sections from UBC API so the server controls the
 * authoritative course title (instead of trusting whatever the client sent).
 * All selected sections must belong to the same UBC course.
 */
async function resolveSectionsToCourse(sectionIds) {
  const sections = await ubcApiService.getCourseSectionsByIds(sectionIds);
  if (!sections || sections.length === 0) {
    return { error: "Could not find the selected sections in UBC API" };
  }
  if (sections.length !== sectionIds.length) {
    return { error: "Some of the selected sections could not be found" };
  }

  const keys = [...new Set(sections.map((s) =>
    `${s.course?.courseSubject?.code || ''}|${s.course?.courseNumber || ''}`
  ))];
  if (keys.length !== 1 || keys[0] === '|') {
    return { error: "All selected sections must belong to the same UBC course" };
  }

  const ubcCourseId = keys[0];

  const first = sections[0];
  const courseTitle =
    first.course?.title ||
    first.course?.abbreviatedTitle ||
    first.abbreviatedTitle ||
    '';
  return { courseTitle, sections, ubcCourseId };
}

async function syncStudentsToCourse(courseId, sectionIds, academicPeriod) {
  try {
    const students = await ubcApiService.getStudentsWithSectionsByIds(sectionIds, academicPeriod);
    if (!students || students.length === 0) return { added: 0 };

    let added = 0;
    for (const s of students) {
      if (!s.puid) continue;
      try {
        let user = await getUserByPuid(s.puid);
        if (!user) {
          await createOrUpdateUser({
            puid: s.puid,
            displayName: s.displayName,
            legalName: s.legalName,
            email: s.email,
            affiliation: ['student'],
          });
          user = await getUserByPuid(s.puid);
        } else if (s.legalName && user.legalName !== s.legalName) {
          // Backfill / refresh the authoritative legal name for a student who
          // already existed (first logged in via CWL, or was synced before this
          // field existed) without disturbing their editable displayName.
          await updateUserLegalName(s.puid, s.legalName);
        }
        if (!user) continue;

        if (!(await isUserInCourse(user._id, courseId))) {
          await createUserCourse(user._id, courseId, { source: MEMBERSHIP_SOURCES.ROSTER_SYNC });
          added += 1;
        }

        for (const sid of (s.sectionIds || [])) {
          await upsertUserCourseSection(user._id, courseId, sid);
        }
      } catch (perStudentError) {
        console.error("syncStudents: skipped one student:", perStudentError);
      }
    }
    return { added };
  } catch (error) {
    console.error("syncStudents failed:", error);
    return { added: 0, error: error.message };
  }
}

const createNewCourse = async (req, res) => {
  try {
    if (!(await isFaculty(req.user))) {
      return res.status(403).json({ error: "Only faculty can create new courses" });
    }

    const {
      campus,
      academicPeriod,
      academicPeriodName,
      sectionIds,
      syncStudents = false,
      force = false,
    } = req.body || {};

    if (!campus || !academicPeriod) {
      return res.status(400).json({ error: "Campus and academic period are required" });
    }
    if (!Array.isArray(sectionIds) || sectionIds.length === 0) {
      return res.status(400).json({ error: "Select at least one section" });
    }

    const resolved = await resolveSectionsToCourse(sectionIds);
    if (resolved.error) return res.status(400).json({ error: resolved.error });

    const { courseTitle, ubcCourseId } = resolved;
    if (!courseTitle) {
      return res.status(400).json({ error: "UBC API did not return a course title for the selected sections" });
    }

    const displaySuffix = campusDisplaySuffix(campus);
    const courseName = displaySuffix ? `${courseTitle} ${displaySuffix}` : courseTitle;

    const baseCode = buildCourseCode(courseTitle, campus);
    if (!baseCode) {
      return res.status(400).json({ error: "Could not derive a course code from the course name" });
    }

    let courseCode = baseCode;
    if (force) {
      courseCode = await findAvailableCourseCode(baseCode);
      if (!courseCode) {
        return res.status(500).json({ error: "Could not find an available course code" });
      }
    } else {
      const existing = await getCourseByCode(baseCode);
      if (existing) {
        return res.status(409).json({
          error: "existing_shell",
          message: "A course shell already exists for this title/campus.",
          existing,
        });
      }
    }

    const courseData = {
      courseName,
      courseCode,
      campus,
      courseAccess: generateCourseAccessCode(),
      owner: req.user?._id,
      ubcCourseId
    };
    const result = await createCourse(courseData);
    const courseId = result.insertedId;
    const userId = req.user?._id;

    if (userId) {
      try {
        await createUserCourse(userId, courseId, { source: MEMBERSHIP_SOURCES.OWNER });
      } catch (userCourseError) {
        console.error("Error creating user-course relationship:", userCourseError);
      }
    }

    for (const s of resolved.sections) {
      try {
        await upsertCourseSection(courseId, {
          sectionId: s.courseSectionId,
          sectionNumber: s.sectionNumber || '',
          academicPeriod,
          academicPeriodName,
          owner: userId,
        });
      } catch (sectionError) {
        console.error("Error saving course section:", sectionError);
      }
    }

    let syncResult = null;
    if (syncStudents) {
      syncResult = await syncStudentsToCourse(courseId, sectionIds, academicPeriod);
    }

    const newCourse = await getCourseById(courseId);
    res.status(201).json({
      success: true,
      message: "Course created successfully",
      course: omitCourseAccess(newCourse),
      ...(syncResult ? { studentsSynced: syncResult.added } : {}),
    });
  } catch (error) {
    console.error("Error creating course:", error);
    res.status(500).json({ error: "Failed to create course", details: error.message });
  }
};

const listEnrollmentCourses = async (req, res) => {
  try {
    if (!(await canUseEnrollmentCode(req.user))) {
      return res.status(403).json({ error: "Only faculty, staff, and administrators can browse courses to join" });
    }
    const q = req.query.q || "";
    const courses = await listCoursesForEnrollment(q);
    res.json({
      success: true,
      courses: courses.map((c) => ({
        _id: c._id.toString(),
        courseName: c.courseName,
        courseCode: c.courseCode,
      })),
    });
  } catch (error) {
    console.error("Error listing enrollment courses:", error);
    res.status(500).json({ error: "Failed to list courses" });
  }
};

const joinCourseWithCode = async (req, res) => {
  try {
    if (!(await canUseEnrollmentCode(req.user))) {
      return res.status(403).json({ error: "Only faculty, staff, and administrators can join a course with an invite code" });
    }

    const { courseId } = req.params;
    const enrollmentCode = req.body?.enrollmentCode ?? req.body?.code;
    if (!enrollmentCode || typeof enrollmentCode !== "string" || !enrollmentCode.trim()) {
      return res.status(400).json({ error: "Invite code is required" });
    }

    const course = await getCourseById(courseId);
    if (!course) return res.status(404).json({ error: "Course not found" });

    const userId = req.user._id || req.user.id;
    if (await isUserInCourse(userId, courseId)) {
      return res.status(409).json({ error: "You are already enrolled in this course" });
    }

    if (!course.courseAccess) {
      return res.status(503).json({
        error: "This course does not have an invite code yet. Ask the course owner to open Settings and generate one.",
      });
    }
    if (!timingSafeEqualString(enrollmentCode.trim(), course.courseAccess)) {
      return res.status(403).json({ error: "Invalid invite code" });
    }

    await createUserCourse(userId, course._id, { source: MEMBERSHIP_SOURCES.INVITE_CODE });
    res.json({
      success: true,
      message: "You have been added to the course",
      course: { _id: course._id.toString(), courseName: course.courseName, courseCode: course.courseCode },
    });
  } catch (error) {
    console.error("Error joining course:", error);
    res.status(500).json({ error: "Failed to join course" });
  }
};

const joinCourseByEnrollmentCode = async (req, res) => {
  try {
    if (!(await canUseEnrollmentCode(req.user))) {
      return res.status(403).json({ error: "Only faculty, staff, and administrators can join a course with an invite code" });
    }
    const enrollmentCode = req.body?.enrollmentCode ?? req.body?.code;
    if (!enrollmentCode || typeof enrollmentCode !== "string" || !enrollmentCode.trim()) {
      return res.status(400).json({ error: "Invite code is required" });
    }

    const course = await getCourseByEnrollmentCode(enrollmentCode.trim());
    if (!course) return res.status(403).json({ error: "Invalid invite code" });

    const userId = req.user._id || req.user.id;
    if (await isUserInCourse(userId, course._id.toString())) {
      return res.status(409).json({ error: "You are already enrolled in this course" });
    }
    if (!course.courseAccess) {
      return res.status(503).json({
        error: "This course does not have an invite code yet. Ask the course owner to open Settings and generate one.",
      });
    }

    await createUserCourse(userId, course._id, { source: MEMBERSHIP_SOURCES.INVITE_CODE });
    res.json({
      success: true,
      message: "You have been added to the course",
      course: { _id: course._id.toString(), courseName: course.courseName, courseCode: course.courseCode },
    });
  } catch (error) {
    console.error("Error joining course by code:", error);
    res.status(500).json({ error: "Failed to join course" });
  }
};

const getEnrollmentCode = async (req, res) => {
  try {
    if (!(await isFaculty(req.user))) {
      return res.status(403).json({ error: "Only faculty can view invite codes" });
    }
    const { courseId } = req.params;
    const userId = req.user._id || req.user.id;
    if (!(await isUserInCourse(userId, courseId))) {
      return res.status(403).json({ error: "You must be a member of this course" });
    }

    let course = await getCourseById(courseId);
    if (!course) return res.status(404).json({ error: "Course not found" });

    if (!course.courseAccess) {
      const newCode = generateCourseAccessCode();
      await updateCourseEnrollmentCode(courseId, newCode);
      course = { ...course, courseAccess: newCode };
    }
    res.json({ success: true, enrollmentCode: course.courseAccess });
  } catch (error) {
    console.error("Error getting enrollment code:", error);
    res.status(500).json({ error: "Failed to load invite code" });
  }
};

const regenerateEnrollmentCode = async (req, res) => {
  try {
    if (!(await isFaculty(req.user))) {
      return res.status(403).json({ error: "Only faculty can regenerate invite codes" });
    }
    const { courseId } = req.params;
    const userId = req.user._id || req.user.id;
    if (!(await isUserInCourse(userId, courseId))) {
      return res.status(403).json({ error: "You must be a member of this course" });
    }

    const course = await getCourseById(courseId);
    if (!course) return res.status(404).json({ error: "Course not found" });

    const enrollmentCode = generateCourseAccessCode();
    await updateCourseEnrollmentCode(courseId, enrollmentCode);
    res.json({
      success: true,
      enrollmentCode,
      message: "Invite code regenerated. Share the new code with faculty, staff, or administrators.",
    });
  } catch (error) {
    console.error("Error regenerating enrollment code:", error);
    res.status(500).json({ error: "Failed to regenerate invite code" });
  }
};

const getCourseSectionsHandler = async (req, res) => {
  try {
    if (!(await isFaculty(req.user))) {
      return res.status(403).json({ error: "Only faculty can view course sections" });
    }
    const { courseId } = req.params;
    const userId = req.user._id || req.user.id;
    if (!(await isUserInCourse(userId, courseId))) {
      return res.status(403).json({ error: "You must be a member of this course" });
    }
    const sections = await getCourseSections(courseId);
    res.json({ success: true, sections });
  } catch (error) {
    console.error("Error getting course sections:", error);
    res.status(500).json({ error: "Failed to retrieve course sections" });
  }
};

const getSectionStudentsHandler = async (req, res) => {
  try {
    if (!(await isFaculty(req.user))) {
      return res.status(403).json({ error: "Only faculty can view section students" });
    }
    const { courseId, sectionId } = req.params;
    const userId = req.user._id || req.user.id;
    if (!(await isUserInCourse(userId, courseId))) {
      return res.status(403).json({ error: "You must be a member of this course" });
    }
    const students = await getSectionStudents(courseId, sectionId);
    res.json({ success: true, students });
  } catch (error) {
    console.error("Error getting section students:", error);
    res.status(500).json({ error: "Failed to retrieve section students" });
  }
};

const addSectionsToCourseHandler = async (req, res) => {
  try {
    if (!(await isFaculty(req.user))) {
      return res.status(403).json({ error: "Only faculty can add sections to courses" });
    }

    const { courseId } = req.params;
    const { sectionIds, academicPeriod, academicPeriodName, syncStudents = false } = req.body;

    if (!academicPeriod) {
      return res.status(400).json({ error: "Academic period is required" });
    }
    if (!Array.isArray(sectionIds) || sectionIds.length === 0) {
      return res.status(400).json({ error: "Select at least one section" });
    }

    const course = await getCourseById(courseId);
    if (!course) {
      return res.status(404).json({ error: "Course not found" });
    }
    // Any faculty member of the course may add sections. A new section (or a
    // legacy one with no owner) is recorded with this user as its owner; one
    // that already has an owner keeps it (see upsertCourseSection).
    const userId = req.user._id || req.user.id;
    if (!(await isUserInCourse(userId, courseId))) {
      return res.status(403).json({ error: "You must be a member of this course to add sections" });
    }

    const resolved = await resolveSectionsToCourse(sectionIds);
    if (resolved.error) return res.status(400).json({ error: resolved.error });

    const baseCode = buildCourseCode(resolved.courseTitle, course.campus);
    if (!course.courseCode.startsWith(baseCode)) {
      return res.status(400).json({ error: `Selected sections belong to a different course (${baseCode}). Expected ${course.courseCode}.` });
    }

    // Sections another instructor already owns. The requester takes one over
    // only when the UBC Academic API lists them as teaching it; otherwise the
    // whole request is refused before anything is written (issue #187).
    const ownedByOthers = await sectionsOwnedByOthers(courseId, resolved.sections, userId);
    let takeovers = [];
    if (ownedByOthers.length > 0) {
      const taught = await sectionIdsTaughtBy(req.user, academicPeriod);
      if (!taught) {
        return res.status(502).json({
          error: "The UBC Academic API could not confirm which sections you teach. Please try again.",
        });
      }
      const refused = ownedByOthers.filter((s) => !taught.has(String(s.courseSectionId)));
      if (refused.length > 0) {
        const labels = refused.map((s) => s.sectionNumber || s.courseSectionId);
        return res.status(409).json({
          error: `${labels.length === 1 ? 'Section' : 'Sections'} ${labels.join(', ')} already ${labels.length === 1 ? 'belongs' : 'belong'} to another instructor in this course. You can take over a section only when the UBC Academic API lists you as teaching it; otherwise ask its owner or the course owner.`,
          sections: refused.map((s) => String(s.courseSectionId)),
        });
      }
      takeovers = ownedByOthers;
    }

    for (const s of resolved.sections) {
      try {
        await upsertCourseSection(courseId, {
          sectionId: s.courseSectionId,
          sectionNumber: s.sectionNumber || '',
          academicPeriod,
          academicPeriodName,
          owner: userId,
        });
      } catch (sectionError) {
        console.error("Error creating section:", sectionError);
      }
    }

    const takenOver = [];
    for (const s of takeovers) {
      try {
        if (await transferSectionOwner(courseId, s.courseSectionId, userId)) {
          takenOver.push(String(s.courseSectionId));
        }
      } catch (transferError) {
        console.error("Error taking over section:", transferError);
      }
    }

    let syncResult = { added: 0 };
    if (syncStudents) {
      // A Canvas-linked section takes its students from Canvas; syncing it
      // from the Academic API as well would re-add everyone Canvas dropped.
      const idsToSync = await withoutCanvasLinkedSections(courseId, sectionIds);
      if (idsToSync.length > 0) {
        syncResult = await syncStudentsToCourse(courseId, idsToSync, academicPeriod);
      }
    }

    res.json({
      success: true,
      message: "Sections successfully added.",
      syncResult,
      takenOver,
    });
  } catch (error) {
    console.error("Error adding sections:", error);
    res.status(500).json({ error: "Failed to add sections" });
  }
};

/**
 * The resolved Academic API sections that already exist in the course with an
 * owner other than userId. A section with no owner is not anyone's yet.
 */
async function sectionsOwnedByOthers(courseId, resolvedSections, userId) {
  const existing = new Map(
    (await getCourseSections(courseId)).map((section) => [String(section.sectionId), section])
  );
  return resolvedSections.filter((s) => {
    const section = existing.get(String(s.courseSectionId));
    return !!section?.owner && String(section.owner) !== String(userId);
  });
}

/**
 * Ids of the sections the UBC Academic API lists the user as teaching in an
 * academic period, as a Set. The PUID comes from the session. Returns null when
 * the API cannot answer, so the caller refuses rather than guesses.
 */
async function sectionIdsTaughtBy(user, academicPeriod) {
  if (!user?.puid) return new Set();
  try {
    const sections = await ubcApiService.getInstructorSections(user.puid, academicPeriod);
    return new Set((sections || []).map((section) => String(section.key)));
  } catch (error) {
    console.error("Error checking the sections an instructor teaches:", error);
    return null;
  }
}

const isCanvasLinked = (section) => section?.lmsLink?.provider === 'canvas';

/**
 * Drop the Canvas-linked sections from a list of section ids when Canvas is
 * configured. Without Canvas configured (or for Moodle-linked sections) the
 * Academic API stays the source of students.
 */
async function withoutCanvasLinkedSections(courseId, sectionIds) {
  if (!isCanvasConfigured()) return sectionIds;
  const sections = await getCourseSections(courseId);
  const canvasLinked = new Set(
    sections.filter(isCanvasLinked).map((section) => String(section.sectionId))
  );
  return sectionIds.filter((id) => !canvasLinked.has(String(id)));
}

/**
 * POST /api/courses/:courseId/sections/:sectionId/sync-students
 * Re-sync one section's students from the UBC Academic API. Guarded by
 * requireOwnedSection (req.localCourseSection); the section document and its
 * owner are left untouched.
 */
const syncSectionStudentsHandler = async (req, res) => {
  try {
    const section = req.localCourseSection;
    if (isCanvasLinked(section) && isCanvasConfigured()) {
      return res.status(409).json({
        success: false,
        error: 'This section syncs students from Canvas.',
      });
    }

    const syncResult = await syncStudentsToCourse(
      req.params.courseId,
      [section.sectionId],
      section.academicPeriod
    );
    if (syncResult.error) {
      return res.status(502).json({
        success: false,
        error: 'The UBC Academic API could not return the students for this section. Please try again.',
      });
    }
    res.json({ success: true, syncResult });
  } catch (error) {
    console.error("Error syncing section students:", error);
    res.status(500).json({ success: false, error: "Failed to sync section students" });
  }
};

const getMyCourseSectionsHandler = async (req, res) => {
  try {
    const { courseId } = req.params;
    const userId = req.user._id || req.user.id;
    console.log(`[getMyCourseSectionsHandler] START. userId: ${userId}, courseId: ${courseId}`);

    if (!(await isUserInCourse(userId, courseId))) {
      console.log(`[getMyCourseSectionsHandler] User not in course!`);
      return res.status(403).json({ error: "You must be a member of this course" });
    }

    let sections;
    if (await isFaculty(req.user)) {
      console.log(`[getMyCourseSectionsHandler] User is faculty.`);
      const course = await getCourseById(courseId);
      const courseOwnerId = course && course.owner ? course.owner.toString() : null;
      console.log(`[getMyCourseSectionsHandler] courseOwnerId: ${courseOwnerId}`);

      const allCourseSections = await getCourseSections(courseId);
      console.log(`[getMyCourseSectionsHandler] allCourseSections found: ${allCourseSections.length}`);

      sections = allCourseSections.filter(s => {
        const sectionOwnerId = s.owner ? s.owner.toString() : courseOwnerId;
        const matches = sectionOwnerId === userId.toString();
        console.log(`[getMyCourseSectionsHandler] section ${s._id} | owner: ${sectionOwnerId} | match: ${matches}`);
        return matches;
      });
    } else {
      console.log(`[getMyCourseSectionsHandler] User is NOT faculty.`);
      sections = await getUserCourseSections(userId, courseId);
    }

    console.log(`[getMyCourseSectionsHandler] Returning ${sections.length} sections.`);
    res.json({ success: true, sections });
  } catch (error) {
    console.error("Error getting user course sections:", error);
    res.status(500).json({ error: "Failed to retrieve your course sections" });
  }
};

// Sections of a course the current viewer is allowed to see: the course owner
// and app administrators get all sections; any other instructor gets only the
// sections they own. Used to scope the Quiz Scores section filter.
const getVisibleCourseSectionsHandler = async (req, res) => {
  try {
    const { courseId } = req.params;
    const userId = req.user._id || req.user.id;
    if (!(await isUserInCourse(userId, courseId))) {
      return res.status(403).json({ error: "You must be a member of this course" });
    }
    const { sections } = await getSectionsForViewer(courseId, req.user);
    res.json({ success: true, sections });
  } catch (error) {
    console.error("Error getting visible course sections:", error);
    res.status(500).json({ error: "Failed to retrieve sections" });
  }
};

const getMyOwnedSectionsHandler = async (req, res) => {
  try {
    if (!(await isFaculty(req.user))) {
      return res.status(403).json({ error: "Only faculty can view owned sections" });
    }
    const userId = req.user._id || req.user.id;
    const sections = await getSectionsByOwner(userId);
    res.json({ success: true, sections });
  } catch (error) {
    console.error("Error getting owned sections:", error);
    res.status(500).json({ error: "Failed to retrieve your owned sections" });
  }
};

const recycleSectionHandler = async (req, res) => {
  try {
    if (!(await isFaculty(req.user))) {
      return res.status(403).json({ error: "Only faculty can recycle sections" });
    }
    const { courseId, sectionId } = req.params;
    const userId = req.user._id || req.user.id;

    // Verify ownership
    const ownedSections = await getSectionsByOwner(userId);
    const ownsSection = ownedSections.some(s =>
      s.courseId.toString() === courseId.toString() && s.sectionId === sectionId
    );

    if (!ownsSection) {
      return res.status(403).json({ error: "You can only recycle sections that you own" });
    }

    const { recycleSection } = require('../services/course-section');
    await recycleSection(courseId, sectionId);
    res.json({ success: true, message: "Users detached successfully" });
  } catch (error) {
    console.error("Error recycling section:", error);
    res.status(500).json({ error: "Failed to recycle section" });
  }
};

// --- Archiving (soft deletion) ----------------------------------------------

/**
 * Archived courses the caller owns — the "Archived courses" tab in the
 * Manage-courses hub. Owner-scoped on purpose: an app administrator manages
 * every course, and every archived course in the deployment is not a page.
 */
const getArchivedCoursesHandler = async (req, res) => {
  try {
    const userId = req.user?._id || req.user?.id;
    const courses = await listArchivedCoursesForOwner(userId);
    res.json({ success: true, courses: courses.map(omitCourseAccess) });
  } catch (error) {
    console.error("Error listing archived courses:", error);
    res.status(500).json({ error: "Failed to retrieve archived courses" });
  }
};

/**
 * Archive a course. Gated on isCourseManager, which is this codebase's standard
 * "who manages this course" test: the owner plus app administrators (the same
 * gate that guards the owner-only settings keys). A co-instructor cannot
 * archive a course however broad their co-instructor permissions are.
 */
const archiveCourseHandler = async (req, res) => {
  try {
    const { courseId } = req.params;
    const course = await getCourseById(courseId);
    if (!course) return res.status(404).json({ error: "Course not found" });

    if (!(await isCourseManager(req.user, courseId))) {
      return res.status(403).json({
        error:
          "Only the course owner or an app administrator can archive this course.",
      });
    }
    if (course.archived === true) {
      return res.status(409).json({ error: "Course is already archived" });
    }

    await archiveCourse(courseId, req.user?._id || req.user?.id);
    const updated = await getCourseById(courseId);
    res.json({ success: true, course: omitCourseAccess(updated) });
  } catch (error) {
    console.error("Error archiving course:", error);
    res.status(500).json({ error: "Failed to archive course" });
  }
};

/**
 * Restore an archived course.
 *
 * Archiving released the course code, so another shell may hold it by now. When
 * it does, the restore is refused with 409 `code_conflict` and a suggested free
 * code; the client re-sends with an explicit `courseCode`. Two live courses
 * never end up sharing a code, and the live course is never the one renamed.
 */
const unarchiveCourseHandler = async (req, res) => {
  try {
    const { courseId } = req.params;
    const course = await getCourseById(courseId);
    if (!course) return res.status(404).json({ error: "Course not found" });

    if (!(await isCourseManager(req.user, courseId))) {
      return res.status(403).json({
        error:
          "Only the course owner or an app administrator can unarchive this course.",
      });
    }
    if (course.archived !== true) {
      return res.status(409).json({ error: "Course is not archived" });
    }

    const requestedCode =
      typeof req.body?.courseCode === "string" ? req.body.courseCode.trim() : "";
    const targetCode = requestedCode || course.courseCode;

    // getCourseByCode only sees live courses, so this cannot match the course
    // being restored — a hit is always a genuine conflict with another shell.
    const clash = await getCourseByCode(targetCode);
    if (clash) {
      if (requestedCode) {
        return res.status(409).json({
          error: "code_conflict",
          message: `The course code "${targetCode}" is already in use by "${clash.courseName}".`,
          conflictingCourseName: clash.courseName,
          suggestedCode: await findAvailableCourseCode(targetCode),
        });
      }
      return res.status(409).json({
        error: "code_conflict",
        message: `Another course is now using the code "${targetCode}". Choose a new code for the course you are restoring.`,
        conflictingCourseName: clash.courseName,
        currentCode: course.courseCode,
        suggestedCode: await findAvailableCourseCode(course.courseCode),
      });
    }

    await unarchiveCourse(courseId, requestedCode || undefined);
    const updated = await getCourseById(courseId);
    res.json({ success: true, course: omitCourseAccess(updated) });
  } catch (error) {
    console.error("Error unarchiving course:", error);
    res.status(500).json({ error: "Failed to unarchive course" });
  }
};

module.exports = {
  getMyCourses,
  updateCourseNicknameHandler,
  reorderMyCoursesHandler,
  getArchivedCoursesHandler,
  archiveCourseHandler,
  unarchiveCourseHandler,
  getCourseByIdHandler,
  getCourseMaterials,
  getCourseQuestions,
  addCourseMaterial,
  createNewCourse,
  listEnrollmentCourses,
  joinCourseWithCode,
  joinCourseByEnrollmentCode,
  getEnrollmentCode,
  regenerateEnrollmentCode,
  getCourseSectionsHandler,
  getSectionStudentsHandler,
  getMyCourseSectionsHandler,
  getMyOwnedSectionsHandler,
  getVisibleCourseSectionsHandler,
  recycleSectionHandler,
  addSectionsToCourseHandler,
  syncSectionStudentsHandler,
};
