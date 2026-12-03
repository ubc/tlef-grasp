// Course permissions on the client. The server decides every key
// (src/utils/course-permissions.js) and sends the resolved map from
// GET /api/users/course/:courseId/access; the client only hides and shows
// from that map, so it can never offer what the API would refuse.
//
// shared/permission-catalog.json is the one list of keys and of the roles
// that can ever hold each one. This file adds what only the client needs:
// labels, icons and the page each key opens.

import catalog from "../../../shared/permission-catalog.json" with { type: "json" };

export const PERMISSION_KEYS = catalog.permissions.map((perm) => perm.key);

const ROLES_BY_KEY = Object.fromEntries(
  catalog.permissions.map((perm) => [perm.key, perm.roles])
);

// Whether a course role can ever hold a key. Owners and app administrators
// hold every key.
export const isOpenToRole = (role, key) => {
  if (!ROLES_BY_KEY[key]) return false;
  if (role === "owner" || role === "admin") return true;
  return ROLES_BY_KEY[key].includes(role);
};

// The checker components use. While the access lookup is loading everything
// is allowed, so navigation does not flicker; the API refuses anything that
// turns out not to be. After that only keys the server sent as true pass.
export const permissionChecker = ({ permissions, isLoading }) => (key) => {
  if (!ROLES_BY_KEY[key]) return false;
  if (isLoading) return true;
  return permissions?.[key] === true;
};

// Instructor pages, in sidebar order, with the key that opens each one.
export const PAGE_PERMISSIONS = [
  {
    key: "dashboard",
    label: "Dashboard",
    icon: "fa-home",
    path: "/dashboard",
    description: "View the instructor dashboard and course analytics.",
  },
  {
    key: "courseMaterials",
    label: "Course Materials",
    icon: "fa-upload",
    path: "/course-materials",
    description: "Upload and manage course source materials.",
  },
  {
    key: "questionGeneration",
    label: "Question Generation",
    icon: "fa-wand-magic-sparkles",
    path: "/question-generation",
    description: "Generate questions from learning objectives with AI.",
  },
  {
    key: "questionBank",
    label: "Question Bank",
    icon: "fa-book",
    path: "/question-bank",
    description:
      "View and edit draft questions. Approving and deleting stay instructor-only.",
  },
  {
    key: "quizzes",
    label: "Quizzes",
    icon: "fa-clipboard-list",
    path: "/quizzes",
    description:
      "View the course quizzes. Creating and publishing stay instructor-only.",
  },
  {
    key: "quizScores",
    label: "Quiz Scores",
    icon: "fa-chart-bar",
    path: "/quiz-scores",
    description: "View student quiz scores and attempt details.",
  },
  {
    key: "questionFlags",
    label: "Question Flags",
    icon: "fa-flag",
    path: "/question-flags",
    description: "Review student-reported question flags and their notes, and resolve them.",
  },
  {
    key: "analytics",
    label: "Analytics",
    icon: "fa-chart-line",
    path: "/analytics",
    description: "View course analytics.",
  },
  {
    key: "users",
    label: "Users",
    icon: "fa-users",
    path: "/users",
    description:
      "View the course roster. Adding, removing, and promoting users stay instructor-only.",
  },
  {
    key: "mySections",
    label: "My Sections",
    icon: "fa-layer-group",
    path: "/my-sections",
    description: "View the sections linked to this course.",
  },
  {
    key: "settings",
    label: "Settings",
    icon: "fa-cog",
    path: "/settings",
    description: "Open course settings, prompts, and the invite code.",
  },
];

// Map a route path to the key that opens it (for nav and route guards).
export const PATH_PERMISSION = Object.fromEntries(
  PAGE_PERMISSIONS.map((page) => [page.path, page.key])
);

// Where to send someone who reaches a page they can't open: their first
// page that is still allowed, or the student dashboard when none is.
export const firstAllowedPath = (can) =>
  PAGE_PERMISSIONS.find((page) => can(page.key))?.path || "/student-dashboard";

// Co-instructor permissions: what the course owner's Settings tab lets them
// switch off for other instructors. The owner and app administrators always
// have full access. A permission is on unless the stored map sets it to false.
export const CO_INSTRUCTOR_PERMISSIONS = [
  {
    key: "courseMaterials",
    label: "Course Materials",
    icon: "fa-upload",
    path: "/course-materials",
    description: "Upload and manage course source materials.",
  },
  {
    key: "questionGeneration",
    label: "Question Generation",
    icon: "fa-wand-magic-sparkles",
    path: "/question-generation",
    description: "Generate questions from learning objectives with AI.",
  },
  {
    key: "questionBank",
    label: "Question Bank",
    icon: "fa-book",
    path: "/question-bank",
    description: "View and manage the saved question library.",
  },
  {
    key: "createQuiz",
    label: "Create Quizzes",
    icon: "fa-clipboard-list",
    path: null,
    description:
      "Create new quizzes. Scheduling existing quizzes is always allowed.",
  },
  {
    key: "settings",
    label: "Settings",
    icon: "fa-cog",
    path: "/settings",
    description:
      "Open course settings, prompts, and the invite code. The Co-Instructor Permissions tab stays owner-only.",
  },
];

// TA permissions: instructors switch individual pages on or off per TA, per
// course. The map is stored on the TA's course membership. TAs can only ever
// hold the keys the catalogue opens to them; nothing else can be switched on,
// and the API refuses it too. Open a new page to TAs by adding "ta" to its
// roles in shared/permission-catalog.json.
export const TA_GRANTABLE_PERMISSION_KEYS = PERMISSION_KEYS.filter((key) =>
  isOpenToRole("ta", key)
);

export const isTaGrantable = (key) => TA_GRANTABLE_PERMISSION_KEYS.includes(key);

// What the instructor's TA-permissions editor offers.
export const TA_GRANTABLE_PERMISSIONS = PAGE_PERMISSIONS.filter((page) =>
  isTaGrantable(page.key)
);

const taPermissionMap = (allowedKeys) =>
  TA_GRANTABLE_PERMISSIONS.reduce((map, perm) => {
    map[perm.key] = allowedKeys.includes(perm.key);
    return map;
  }, {});

// Presets fill in the checkbox grid; the instructor can fine-tune afterwards.
// A preset is offered only once every page it grants is grantable, and not
// when it would grant exactly what an earlier preset does.
const PRESET_DEFINITIONS = [
  {
    id: "full",
    label: "Full Access",
    description: "Everything a TA can do: all pages and features.",
    keys: TA_GRANTABLE_PERMISSION_KEYS,
  },
  {
    id: "grader",
    label: "Grader",
    description: "Scores and student-reported question flags only.",
    keys: ["dashboard", "quizScores", "questionFlags"],
  },
  {
    id: "content",
    label: "Content Assistant",
    description: "Materials, question generation, and the question bank.",
    keys: ["dashboard", "courseMaterials", "questionGeneration", "questionBank"],
  },
];

const sameKeys = (a, b) => a.length === b.length && a.every((key) => b.includes(key));

export const TA_PERMISSION_PRESETS = PRESET_DEFINITIONS.filter(
  (preset, index) =>
    preset.keys.every(isTaGrantable) &&
    !PRESET_DEFINITIONS.slice(0, index).some(
      (earlier) => earlier.keys.every(isTaGrantable) && sameKeys(earlier.keys, preset.keys)
    )
).map(({ keys, ...preset }) => ({ ...preset, permissions: taPermissionMap(keys) }));
