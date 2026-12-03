import { useQuery } from "@tanstack/react-query";
import { api } from "../lib/api";
import { queryKeys } from "../lib/queryKeys";
import { useSelectedCourseId } from "../stores/appStore";
import { useCurrentUser } from "./useCurrentUser";

// What the current user is in the selected course, as resolved by the server:
// the display role, and every permission key decided by the same code the API
// checks with. A promoted TA has a global staff affiliation so shared API
// middleware can recognize them, but that affiliation only unlocks instructor
// UI in their TA course. Students are never staff in a course, so they are not
// looked up.
export function useCourseAccess() {
  const courseId = useSelectedCourseId();
  const { user, isFaculty, isStaff } = useCurrentUser();
  const needsCourseLookup =
    !!user && !!courseId && (isFaculty || isStaff || !!user.isAppAdministrator);

  const query = useQuery({
    queryKey: queryKeys.courseAccess(courseId),
    queryFn: () => api.get(`/api/users/course/${courseId}/access`),
    enabled: needsCourseLookup,
    retry: false,
  });

  const hasStaffAccess = isFaculty || query.data?.hasStaffAccess === true;
  const role = isFaculty
    ? "faculty"
    : hasStaffAccess
      ? query.data?.role || "staff"
      : "student";

  return {
    ...query,
    hasStaffAccess,
    role,
    // The role the permission keys were judged by: "owner", "instructor",
    // "staff", "ta", "admin", or null.
    courseRole: query.data?.courseRole ?? null,
    permissions: query.data?.permissions || null,
    isLoading: needsCourseLookup && query.isPending,
  };
}
