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

// ---------------------------------------------------------------------------
// Editing permissions (Settings → Role permissions, Users → Permissions).
//
// Each editable role has a course default for every key it can hold, and each
// person can be set differently from that default. Stored maps hold only what
// differs; the server checks every map before storing it.

const CATALOG = Object.fromEntries(catalog.permissions.map((perm) => [perm.key, perm]));

// The roles whose permissions can be set, as Settings and the Users page name them.
export const EDITABLE_ROLES = [
  { id: "instructor", label: "Co-instructors" },
  { id: "staff", label: "Staff" },
  { id: "ta", label: "TAs" },
];

const ACTION_LABELS = {
  approveQuestions: "Approve questions",
  deleteQuestions: "Delete questions",
  createQuiz: "Create quizzes",
  shiftDeadlines: "Schedule quizzes",
  gradeAttempts: "Grade attempts",
  gradeExport: "Download grades",
  manageRoster: "Add and remove people",
  manageTaRoles: "Manage TAs",
  accessLog: "Access history",
  manageSections: "Manage sections",
  enrollmentCode: "Invite code",
  editGenerationSettings: "AI generation settings",
  managePermissions: "Manage permissions",
  removeInstructors: "Remove instructors",
  archiveCourse: "Archive course",
  renameCourse: "Rename course",
};

const LABELS = {
  ...Object.fromEntries(PAGE_PERMISSIONS.map((page) => [page.key, page.label])),
  ...ACTION_LABELS,
};

export const permissionLabel = (key) => LABELS[key] || key;
export const permissionDescription = (key) => CATALOG[key]?.description || "";

// How the editors group keys. Keys no role can be given (owner-only ones,
// such as managing permissions) are not listed: there is nothing to set.
export const PERMISSION_GROUPS = [
  { id: "pages", label: "Pages", keys: PAGE_PERMISSIONS.map((page) => page.key) },
  { id: "questions", label: "Questions", keys: ["approveQuestions", "deleteQuestions"] },
  {
    id: "quizzes",
    label: "Quizzes and grades",
    keys: ["createQuiz", "shiftDeadlines", "gradeAttempts", "gradeExport"],
  },
  { id: "people", label: "People", keys: ["manageRoster", "manageTaRoles", "accessLog"] },
  { id: "course", label: "Course", keys: ["manageSections", "enrollmentCode"] },
];

// The keys a role can be given, in editor order.
export const editableKeys = (role) =>
  PERMISSION_GROUPS.flatMap((group) => group.keys).filter((key) => isOpenToRole(role, key));

// A key's value for a role before anything is stored.
export const catalogDefault = (role, key) =>
  isOpenToRole(role, key) && !(CATALOG[key].defaultOff || []).includes(role);

// The course defaults as saved. Courses whose owner has not saved per-role
// defaults keep the one map that used to apply to instructors and staff.
const savedRoleDefaults = (settings, role) => {
  const saved = settings?.permissionDefaults?.[role];
  if (saved) return saved;
  if (role === "instructor" || role === "staff") return settings?.coInstructorPermissions || {};
  return {};
};

// On/off for every key each role can be given, as the course defaults stand.
export const roleDefaultsGrid = (settings) =>
  Object.fromEntries(
    EDITABLE_ROLES.map(({ id }) => {
      const saved = savedRoleDefaults(settings, id);
      return [
        id,
        Object.fromEntries(
          editableKeys(id).map((key) => [
            key,
            typeof saved[key] === "boolean" ? saved[key] : catalogDefault(id, key),
          ])
        ),
      ];
    })
  );

// The grid with nothing changed from the catalogue.
export const catalogDefaultsGrid = () => roleDefaultsGrid({ permissionDefaults: { instructor: {}, staff: {}, ta: {} } });

// What Settings saves: for every role, only the keys set differently from the
// catalogue. Every role is sent, so the old co-instructor map stops applying.
export const toPermissionDefaults = (grid) =>
  Object.fromEntries(
    EDITABLE_ROLES.map(({ id }) => [
      id,
      Object.fromEntries(
        Object.entries(grid[id] || {}).filter(([key, value]) => value !== catalogDefault(id, key))
      ),
    ])
  );
