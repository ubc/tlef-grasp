import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useCurrentUser } from "../hooks/useCurrentUser";
import { useMyCourseProfiles, useArchivedCourses } from "../hooks/useCourses";
import { useAppStore } from "../stores/appStore";
import LoginTab from "./onboarding/LoginTab";
import JoinTab from "./onboarding/JoinTab";
import ArchivedTab from "./onboarding/ArchivedTab";
import SetupWizard from "./onboarding/SetupWizard";
import { CalmSpinner } from "../components/ui/progress";

export default function Onboarding() {
  const navigate = useNavigate();
  const { user, isFaculty, isStudent, canJoinCourses } = useCurrentUser();
  const selectedCourse = useAppStore((state) => state.selectedCourse);
  const setSelectedCourse = useAppStore((state) => state.setSelectedCourse);

  const { courses, isPending: coursesPending } = useMyCourseProfiles();
  // isLoading rather than isPending: the query is disabled for students, where
  // isPending never resolves.
  const { courses: archivedCourses, isLoading: archivedLoading } =
    useArchivedCourses();

  // An archived course counts as a valid selection: its owner is entitled to be
  // sitting in it read-only, and clearing it here would strand them.
  const hasValidSelection =
    !coursesPending &&
    !archivedLoading &&
    Boolean(selectedCourse) &&
    (courses.some((c) => (c._id || c.id) === selectedCourse.id) ||
      archivedCourses.some((c) => c.id === selectedCourse.id));

  // A selection left over from a now-deleted course (e.g. after a DB reset)
  // would strand the user on a "No course available" dashboard, so drop it once
  // the real course list has settled. A *still-valid* selection is left alone:
  // the sidebar links here on purpose, so the user keeps their course and can
  // back out to their dashboard unchanged. The ref ensures we act on the first
  // settled load only — never mid-flow after creating/joining a course.
  const staleCheckDone = useRef(false);
  useEffect(() => {
    // Both lists must have settled: an archived selection looks stale while the
    // archived query is still in flight, and clearing it would strand an owner
    // who arrived here from an archived course.
    if (staleCheckDone.current || !user || coursesPending || archivedLoading) return;
    staleCheckDone.current = true;

    if (selectedCourse && !hasValidSelection) setSelectedCourse(null);
  }, [
    user,
    coursesPending,
    archivedLoading,
    selectedCourse,
    hasValidSelection,
    setSelectedCourse,
  ]);

  const [activeTab, setActiveTab] = useState(null);

  // Enrollment-code "Join a course" is for faculty, SAML staff, and
  // administrators; not students, and not promoted TAs (server decides).
  const canJoinByCode = canJoinCourses;

  // Pick the initial tab once the course list arrives (legacy determineInitialTab)
  useEffect(() => {
    if (activeTab !== null || !user || coursesPending) return;
    const hasCourses = courses.length > 0;
    if (isStudent) {
      setActiveTab("login");
    } else if (isFaculty) {
      setActiveTab(hasCourses ? "login" : "setup");
    } else {
      setActiveTab("login");
    }
  }, [activeTab, user, coursesPending, courses.length, isStudent, isFaculty]);

  const tabs = [
    ...(isFaculty ? [{ id: "setup", label: "New Course Setup" }] : []),
    { id: "login", label: "Login to Existing Dashboard" },
    ...(canJoinByCode ? [{ id: "join", label: "Join a course" }] : []),
    // The only route into an archived course, so it appears as soon as the
    // instructor has one rather than being a permanent empty tab.
    ...(archivedCourses.length > 0
      ? [{ id: "archived", label: "Archived courses" }]
      : []),
  ];

  useEffect(() => {
    document.title = "GRASP - Onboarding";
  }, []);

  const handleSignOut = () => {
    setSelectedCourse(null);
    window.location.href = "/auth/logout";
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-[#667eea] to-[#764ba2] px-5 py-10">
      <div className="mx-auto w-full max-w-[700px]">
        {/* Escape hatches */}
        <div className="mb-4 flex justify-end gap-2">
          {hasValidSelection && (
            <button
              type="button"
              onClick={() =>
                navigate(isStudent ? "/student-dashboard" : "/dashboard")
              }
              className="inline-flex items-center gap-2 rounded-lg bg-white/20 px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-white/30"
            >
              <i className="fas fa-arrow-left" />
              Back to Dashboard
            </button>
          )}
          {user?.isAppAdministrator && (
            <button
              type="button"
              onClick={() => navigate("/administration")}
              className="inline-flex items-center gap-2 rounded-lg bg-white/20 px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-white/30"
            >
              <i className="fas fa-tools" />
              Administration
            </button>
          )}
          <button
            type="button"
            onClick={handleSignOut}
            className="inline-flex items-center gap-2 rounded-lg bg-white/20 px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-white/30"
          >
            <i className="fas fa-sign-out-alt" />
            Sign Out
          </button>
        </div>

        {/* Tab navigation */}
        <div className="flex flex-wrap justify-center gap-2">
          {tabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`rounded-t-xl px-4 py-2.5 text-sm font-semibold transition-colors sm:px-6 sm:py-3 ${activeTab === tab.id
                ? "bg-white text-ink"
                : "bg-white/20 text-white hover:bg-white/30"
                }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {/* Card */}
        <div className="relative overflow-hidden rounded-[20px] bg-white p-6 shadow-[0_20px_40px_rgba(0,0,0,0.1)] sm:p-10">
          <div className="absolute top-0 right-0 left-0 h-1 bg-gradient-to-r from-[#4facfe] to-[#00f2fe]" />
          {activeTab === null ? (
            <div className="flex items-center justify-center gap-3 py-8 text-muted">
              <CalmSpinner />
              <span>Loading...</span>
            </div>
          ) : activeTab === "login" ? (
            <LoginTab
              courses={courses}
              isLoading={coursesPending}
              isStudent={isStudent}
              canCreate={isFaculty}
              onSwitchToSetup={() => setActiveTab("setup")}
            />
          ) : activeTab === "join" ? (
            <JoinTab />
          ) : activeTab === "archived" ? (
            <ArchivedTab />
          ) : (
            <SetupWizard />
          )}
        </div>
      </div>
    </div>
  );
}
