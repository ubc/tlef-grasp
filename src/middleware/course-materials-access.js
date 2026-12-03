const { assertCoursePermission } = require('../utils/course-permissions');

/**
 * Gate a `/courses/:courseId/...` route to the people who may add materials to
 * that course: the courseMaterials permission, which nobody without a staff
 * role in the course holds. The same check file upload makes
 * (controllers/material.js uploadFileHandler).
 */
async function requireCourseMaterialsAccess(req, res, next) {
  try {
    const { courseId } = req.params;
    if (!(await assertCoursePermission(req, res, courseId, 'courseMaterials'))) return;
    next();
  } catch (error) {
    next(error);
  }
}

module.exports = { requireCourseMaterialsAccess };
