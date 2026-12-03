const express = require("express");
const router = express.Router();
const quizController = require("../controllers/quiz");
const gradeExportController = require("../controllers/grade-export");
const { requireCoursePermission } = require("../utils/course-permissions");
const { checkLimiter } = require("../middleware/rate-limit");
const {
  requireActiveCourse,
  resolveCourseFromQuiz,
  resolveCourseFromFlag,
} = require("../middleware/course-archive");

// Archived-course gate. Three layers because the course arrives three ways:
// in the body/query (quiz creation, score filters), in the path, or one lookup
// away behind a quiz id. Each layer resolves nothing and passes through on the
// routes it does not apply to.
router.use(requireActiveCourse());
router.use("/course/:courseId", requireActiveCourse());
router.use("/flags/course/:courseId", requireActiveCourse());
router.use("/:quizId", requireActiveCourse({ resolve: resolveCourseFromQuiz }));
// Flag status updates name neither a course nor a quiz — only the flag, which
// the "/:quizId" layer above sees as the literal segment "flags" and resolves
// to nothing. The flag document carries its own courseId.
router.use("/flags/:flagId", requireActiveCourse({ resolve: resolveCourseFromFlag }));

/**
 * GET /api/quiz/course/:courseId
 * Get all quizzes for a course
 */
router.get("/course/:courseId", quizController.getQuizzesByCourseHandler);

/**
 * GET /api/quiz/course/:courseId/with-questions
 * All quizzes for a course with their questions attached (staff and above —
 * the instructor view includes correct answers).
 */
router.get(
  "/course/:courseId/with-questions",
  quizController.getQuizzesByCourseWithQuestionsHandler
);

/**
 * GET /api/quiz/course/:courseId/student-overview
 * Published, currently-open quizzes with the student's personalized question
 * counts. No question content or answers are included.
 */
router.get(
  "/course/:courseId/student-overview",
  quizController.getStudentQuizOverviewHandler
);

/** Quiz release/deadline events scoped to the current viewer. */
router.get("/course/:courseId/calendar", quizController.getQuizCalendarHandler);

/**
 * GET /api/quiz/course/:courseId/grade-export?sectionId=
 * GET /api/quiz/course/:courseId/grade-export/csv?sectionId=&quizIds=a,b[&questionsCorrect=1]
 * One section's grades as a CSV for Canvas's gradebook import (#126).
 * Instructors and app administrators only, not TAs.
 */
router.get(
  "/course/:courseId/grade-export",
  requireCoursePermission("gradeExport"),
  gradeExportController.getGradeExportOverviewHandler
);
router.get(
  "/course/:courseId/grade-export/csv",
  requireCoursePermission("gradeExport"),
  gradeExportController.downloadGradeCsvHandler
);

/**
 * POST /api/quiz/course/:courseId/schedules/shift
 * Shift the schedules of several quizzes by one offset; `dryRun` previews.
 */
router.post(
  "/course/:courseId/schedules/shift",
  express.json(),
  quizController.shiftQuizSchedulesHandler
);

router.get("/my-scores", quizController.getMyScoresHandler);

/** Quiz-question reports submitted by students, separate from bank flagStatus. */
router.get("/flags/mine", quizController.getMyQuestionFlagsHandler);
router.get(
  "/flags/course/:courseId",
  quizController.getCourseQuestionFlagsHandler
);
router.put(
  "/flags/:flagId/status",
  express.json(),
  quizController.updateQuestionFlagStatusHandler
);
router.post("/:quizId/flags", express.json(), quizController.saveStudentQuestionFlagHandler);

/**
 * GET /api/quiz/:quizId/schedules
 * Per-section release/expire schedule for a quiz (instructors).
 */
router.get("/:quizId/schedules", quizController.getQuizSchedulesHandler);

/**
 * PUT /api/quiz/:quizId/schedules
 * Replace a quiz's per-section release/expire schedule (instructors).
 */
router.put("/:quizId/schedules", express.json(), quizController.updateQuizSchedulesHandler);

/**
 * GET /api/quiz/:quizId
 * Get a quiz by ID
 */
router.get("/:quizId", quizController.getQuizByIdHandler);

/**
 * POST /api/quiz
 * Create a new quiz
 */
router.post("/", quizController.createQuizHandler);

/**
 * PUT /api/quiz/:quizId
 * Update a quiz
 */
router.put("/:quizId", quizController.updateQuizHandler);

/**
 * DELETE /api/quiz/:quizId
 * Delete a quiz
 */
router.delete("/:quizId", quizController.deleteQuizHandler);

/**
 * POST /api/quiz/:quizId/questions
 * Add questions to a quiz
 */
router.post("/:quizId/questions", quizController.addQuizQuestionsHandler);

/**
 * POST /api/quiz/:quizId/existing-questions
 * Add already-saved course questions to a quiz.
 */
router.post(
  "/:quizId/existing-questions",
  quizController.addExistingQuizQuestionsHandler
);

/**
 * GET /api/quiz/:quizId/questions
 * Get all questions in a quiz. Requires course membership; answers are only
 * included for callers with staff access in the quiz's course.
 * Query params: approvedOnly (optional) - request the approved-only student
 * selection. It does NOT decide whether answers are returned — staff access does.
 */
router.get("/:quizId/questions", quizController.getQuizQuestionsHandler);

/**
 * POST /api/quiz/:quizId/question/:questionId/check
 * Check if a selected answer is correct (secure server-side validation)
 */
// checkLimiter: this endpoint can trigger a paid LLM grading call per request.
router.post("/:quizId/question/:questionId/check", checkLimiter, quizController.checkQuestionAnswerHandler);

/**
 * PUT /api/quiz/:quizId/question/:questionId/grade-review
 * Record the current student's accept/deny reaction to the AI grade on their
 * own attempt (issue #76). Acts only on the authenticated user's attempt.
 */
router.put(
  "/:quizId/question/:questionId/grade-review",
  express.json(),
  quizController.recordGradeReviewHandler
);

/**
 * GET /api/quiz/:quizId/scores
 * Get scores for a quiz with student data (Instructors only)
 */
router.get("/:quizId/scores", quizController.getQuizScoresHandler);

/**
 * GET /api/quiz/:quizId/student/:userId/attempts
 * Get detailed student attempt answers for a specific quiz (Instructors only)
 */
router.get("/:quizId/student/:userId/attempts", quizController.getStudentQuizAttemptHandler);

/**
 * PUT /api/quiz/:quizId/student/:userId/grade
 * Grade/override an open-ended or AI-graded fill-in-the-blank attempt for a
 * student (Faculty only).
 */
router.put("/:quizId/student/:userId/grade", express.json(), quizController.gradeAttemptHandler);

module.exports = router;
