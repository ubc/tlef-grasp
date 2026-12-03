import { lazy, Suspense } from "react";
import { Routes, Route, Navigate } from "react-router-dom";
import {
  RequireAuth,
  RequireOnboarded,
  RequireRole,
  RequireCoursePermission,
  RequireAppAdministrator,
} from "./components/guards";
import AppLayout from "./components/layout/AppLayout";
import Landing from "./pages/Landing";
import { CalmSpinner } from "./components/ui/progress";

// Every page beyond the landing screen is lazy-loaded so each route ships as
// its own chunk (KaTeX/SMILES only load with the pages that render questions).
const Team = lazy(() => import("./pages/Team"));
const Onboarding = lazy(() => import("./pages/Onboarding"));
const Dashboard = lazy(() => import("./pages/Dashboard"));
const CourseMaterials = lazy(() => import("./pages/CourseMaterials"));
const QuestionGeneration = lazy(() => import("./pages/QuestionGeneration"));
const QuestionBank = lazy(() => import("./pages/QuestionBank"));
const Quizzes = lazy(() => import("./pages/Quizzes"));
const QuizScores = lazy(() => import("./pages/QuizScores"));
const QuestionFlags = lazy(() => import("./pages/QuestionFlags"));
const Analytics = lazy(() => import("./pages/Analytics"));
const MySections = lazy(() => import("./pages/MySections"));
const Users = lazy(() => import("./pages/Users"));
const Settings = lazy(() => import("./pages/Settings"));
const Administration = lazy(() => import("./pages/Administration"));
const Profile = lazy(() => import("./pages/Profile"));
const StudentDashboard = lazy(() => import("./pages/StudentDashboard"));
const StudentQuiz = lazy(() => import("./pages/StudentQuiz"));
const QuizSummary = lazy(() => import("./pages/QuizSummary"));
const Achievements = lazy(() => import("./pages/Achievements"));
const MyQuestionFlags = lazy(() => import("./pages/MyQuestionFlags"));

function PageFallback() {
  return (
    <div className="flex items-center justify-center p-24 text-muted">
      <CalmSpinner size="lg" className="mr-3" />
      Loading...
    </div>
  );
}

export default function App() {
  return (
    <Suspense fallback={<PageFallback />}>
      <Routes>
        <Route path="/" element={<Landing />} />
        {/* Public, like the landing page it is reached from: the footer link
            has to work before anyone has signed in. */}
        <Route path="/team" element={<Team />} />

        <Route element={<RequireAuth />}>
          <Route path="/onboarding" element={<Onboarding />} />
          {/* App-wide, like onboarding: it acts on every course, so it sits
              outside the course shell and needs no selected course. */}
          <Route element={<RequireAppAdministrator />}>
            <Route path="/administration" element={<Administration />} />
          </Route>

          {/* Student dashboard works without a course (shows a no-course state) */}
          <Route element={<AppLayout />}>
            <Route path="/student-dashboard" element={<StudentDashboard />} />
            <Route path="/profile" element={<Profile />} />
          </Route>

          <Route element={<RequireOnboarded />}>
            <Route element={<AppLayout />}>
              {/* Instructor pages (staff and faculty). Each one also needs
                  its course permission key, which the server resolves for
                  the user's role in this course. */}
              <Route element={<RequireRole min="staff" />}>
                <Route element={<RequireCoursePermission permission="dashboard" />}>
                  <Route path="/dashboard" element={<Dashboard />} />
                </Route>
                <Route element={<RequireCoursePermission permission="courseMaterials" />}>
                  <Route path="/course-materials" element={<CourseMaterials />} />
                </Route>
                <Route element={<RequireCoursePermission permission="questionGeneration" />}>
                  <Route path="/question-generation" element={<QuestionGeneration />} />
                </Route>
                <Route element={<RequireCoursePermission permission="questionBank" />}>
                  <Route path="/question-bank" element={<QuestionBank />} />
                </Route>
                <Route element={<RequireCoursePermission permission="quizzes" />}>
                  <Route path="/quizzes" element={<Quizzes />} />
                </Route>
                <Route element={<RequireCoursePermission permission="quizScores" />}>
                  <Route path="/quiz-scores" element={<QuizScores />} />
                </Route>
                <Route element={<RequireCoursePermission permission="questionFlags" />}>
                  <Route path="/question-flags" element={<QuestionFlags />} />
                </Route>
                <Route element={<RequireCoursePermission permission="analytics" />}>
                  <Route path="/analytics" element={<Analytics />} />
                </Route>
                <Route element={<RequireCoursePermission permission="users" />}>
                  <Route path="/users" element={<Users />} />
                </Route>
                <Route element={<RequireCoursePermission permission="mySections" />}>
                  <Route path="/my-sections" element={<MySections />} />
                </Route>
                <Route element={<RequireCoursePermission permission="settings" />}>
                  <Route path="/settings" element={<Settings />} />
                </Route>
              </Route>

              {/* Student pages (all authenticated users) */}
              <Route path="/quiz" element={<StudentQuiz />} />
              <Route path="/quiz-summary" element={<QuizSummary />} />
              <Route path="/achievements" element={<Achievements />} />
              <Route path="/my-question-flags" element={<MyQuestionFlags />} />
            </Route>
          </Route>
        </Route>

        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </Suspense>
  );
}
