// Everyone here is faculty; utils/course-permissions.js covers other roles.
jest.mock('../../src/utils/auth', () => ({
  isAppAdministrator: jest.fn(),
  isFaculty: jest.fn(),
  isStaff: jest.fn(),
}));

jest.mock('../../src/services/course', () => ({
  getCourseById: jest.fn(),
}));

jest.mock('../../src/services/settings', () => ({
  getSettings: jest.fn(),
}));

jest.mock('../../src/services/user-course', () => ({
  getUserCourseMembership: jest.fn(),
}));

jest.mock('../../src/services/user', () => ({
  getUserById: jest.fn(),
}));

const { isAppAdministrator, isFaculty, isStaff } = require('../../src/utils/auth');
const { getCourseById } = require('../../src/services/course');
const settingsService = require('../../src/services/settings');
const { getUserCourseMembership } = require('../../src/services/user-course');
const { hasCoursePermission } = require('../../src/utils/course-permissions');

const PERMISSION_KEYS = {
  COURSE_MATERIALS: 'courseMaterials',
  QUESTION_GENERATION: 'questionGeneration',
  QUESTION_BANK: 'questionBank',
  CREATE_QUIZ: 'createQuiz',
  SETTINGS: 'settings',
};

describe('hasCoursePermission for instructors, owners and admins', () => {
  beforeEach(() => {
    isAppAdministrator.mockResolvedValue(false);
    getCourseById.mockResolvedValue({ _id: 'course-1', owner: 'owner-1' });
    settingsService.getSettings.mockResolvedValue({});
    isFaculty.mockResolvedValue(true);
    isStaff.mockResolvedValue(false);
    getUserCourseMembership.mockResolvedValue({ courseId: 'course-1' });
  });

  it('denies missing users or missing course IDs before loading course settings', async () => {
    await expect(
      hasCoursePermission(null, 'course-1', PERMISSION_KEYS.CREATE_QUIZ)
    ).resolves.toBe(false);
    await expect(
      hasCoursePermission({ _id: 'user-1' }, '', PERMISSION_KEYS.CREATE_QUIZ)
    ).resolves.toBe(false);

    expect(getCourseById).not.toHaveBeenCalled();
    expect(settingsService.getSettings).not.toHaveBeenCalled();
  });

  it('allows app administrators and course owners regardless of settings', async () => {
    isAppAdministrator.mockResolvedValueOnce(true);

    await expect(
      hasCoursePermission(
        { _id: 'admin-1' },
        'course-1',
        PERMISSION_KEYS.COURSE_MATERIALS
      )
    ).resolves.toBe(true);
    expect(getCourseById).not.toHaveBeenCalled();

    settingsService.getSettings.mockResolvedValueOnce({
      permissionDefaults: { instructor: { [PERMISSION_KEYS.COURSE_MATERIALS]: false }, staff: { [PERMISSION_KEYS.COURSE_MATERIALS]: false } },
    });

    await expect(
      hasCoursePermission(
        { _id: 'owner-1' },
        'course-1',
        PERMISSION_KEYS.COURSE_MATERIALS
      )
    ).resolves.toBe(true);
  });

  it('allows co-instructors by default and denies only explicitly disabled permissions', async () => {
    await expect(
      hasCoursePermission(
        { _id: 'co-instructor-1' },
        'course-1',
        PERMISSION_KEYS.QUESTION_BANK
      )
    ).resolves.toBe(true);

    settingsService.getSettings.mockResolvedValueOnce({
      permissionDefaults: { instructor: { [PERMISSION_KEYS.QUESTION_BANK]: false }, staff: { [PERMISSION_KEYS.QUESTION_BANK]: false } },
    });

    await expect(
      hasCoursePermission(
        { _id: 'co-instructor-1' },
        'course-1',
        PERMISSION_KEYS.QUESTION_BANK
      )
    ).resolves.toBe(false);
  });

  // A non-member used to pass (an absent permission map means "allowed"),
  // which made the check unsafe wherever a handler forgot course access.
  it('refuses anyone who is not a member of the course', async () => {
    getUserCourseMembership.mockResolvedValue(null);

    await expect(
      hasCoursePermission({ _id: 'outsider-1' }, 'course-1', PERMISSION_KEYS.QUESTION_BANK)
    ).resolves.toBe(false);
    expect(getUserCourseMembership).toHaveBeenCalledWith('outsider-1', 'course-1');
  });

  it('lets the owner through even without a membership', async () => {
    getUserCourseMembership.mockResolvedValue(null);

    await expect(
      hasCoursePermission({ _id: 'owner-1' }, 'course-1', PERMISSION_KEYS.QUESTION_BANK)
    ).resolves.toBe(true);
    expect(settingsService.getSettings).not.toHaveBeenCalled();
  });

  it('recognizes only app administrators and owners as course managers', async () => {
    await expect(hasCoursePermission({ _id: 'owner-1' }, 'course-1', 'archiveCourse')).resolves.toBe(true);
    await expect(hasCoursePermission({ _id: 'co-instructor-1' }, 'course-1', 'archiveCourse')).resolves.toBe(
      false
    );
  });
});
