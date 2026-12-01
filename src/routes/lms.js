const express = require('express');
const { requireOwnedSection } = require('../middleware/lms-section-access');
const lmsSectionLinkService = require('../services/lms-section-link');
const { requireActiveCourse } = require('../middleware/course-archive');

const router = express.Router();

// Unlinking a section from an LMS is a write against the course.
router.use('/courses/:courseId', requireActiveCourse());

router.delete(
  '/courses/:courseId/sections/:sectionId/link',
  requireOwnedSection,
  async (req, res, next) => {
    try {
      const removed = await lmsSectionLinkService.removeSectionLmsLink(
        req.params.courseId,
        req.params.sectionId
      );
      if (!removed) {
        return res.status(404).json({
          success: false,
          error: 'GRASP section not found',
        });
      }
      res.status(204).end();
    } catch (error) {
      next(error);
    }
  }
);

// After a section changes owner, its new owner keeps the existing link (or
// removes it with the DELETE above) before GRASP uses it again (issue #187).
router.post(
  '/courses/:courseId/sections/:sectionId/link/confirm',
  requireOwnedSection,
  async (req, res, next) => {
    try {
      const confirmed = await lmsSectionLinkService.confirmSectionLmsLink(
        req.params.courseId,
        req.params.sectionId
      );
      if (!confirmed) {
        return res.status(404).json({
          success: false,
          error: 'This section is not linked to an LMS',
        });
      }
      res.json({
        success: true,
        link: await lmsSectionLinkService.getSectionLmsLink(
          req.params.courseId,
          req.params.sectionId
        ),
      });
    } catch (error) {
      next(error);
    }
  }
);

module.exports = router;
