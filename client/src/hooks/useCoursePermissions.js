import { useCourseAccess } from "./useCourseAccess";
import { firstAllowedPath, permissionChecker } from "../lib/permissions";

// What the current user may do in the selected course, one catalogue key at a
// time: can("approveQuestions"), can("settings"), ... The server resolves
// every key for every role (owner, co-instructor, staff, TA, administrator);
// this hook only reads the result, so the client hides exactly what the API
// refuses. See lib/permissions.js for the loading behaviour.
export function useCoursePermissions() {
  const { courseRole, permissions, isLoading } = useCourseAccess();
  const can = permissionChecker({ permissions, isLoading });

  return {
    courseRole,
    isOwner: courseRole === "owner",
    isLoading,
    can,
    // Where to send someone who reaches a page they can't open.
    firstAllowedPath: () => firstAllowedPath(can),
  };
}
