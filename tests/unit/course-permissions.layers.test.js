// The stored maps the resolver reads (utils/course-permissions.js): a person's
// own settings come first, then the course default for their role, then the
// catalogue. Also how maps are checked before they are stored, the older
// fields still read for data saved before per-role defaults existed, and the
// startup step that moves old TA maps across.

jest.mock('../../src/services/database', () => ({
  connect: jest.fn(),
}));

jest.mock('../../src/services/user-course', () => ({
  ...jest.requireActual('../../src/services/user-course'),
  getUserCourseMembership: jest.fn(),
}));

jest.mock('../../src/services/course', () => ({
  getCourseById: jest.fn().mockResolvedValue({ _id: 'course-1', owner: 'owner-1' }),
}));
jest.mock('../../src/services/settings', () => ({
  getSettings: jest.fn().mockResolvedValue({}),
}));
jest.mock('../../src/services/user', () => ({
  getUserById: jest.fn().mockResolvedValue(null),
}));

const { getUserCourseMembership, migrateTaPermissionMaps } = require('../../src/services/user-course');
const { migrateCoInstructorPermissions } = jest.requireActual('../../src/services/settings');
const settingsService = require('../../src/services/settings');
const {
  COURSE_ROLES,
  PERMISSION_KEYS,
  isOpenToRole,
  hasCoursePermission,
  personalLayer,
  roleDefaultLayer,
  sanitizePermissionMap,
  sanitizePermissionDefaults,
} = require('../../src/utils/course-permissions');
const { grantTaPage } = require('../fixtures/ta-grant');

const COURSE_ID = 'course-1';
const faculty = { _id: 'prof-1', puid: 'prof-1', affiliation: ['faculty'] };
const samlStaff = { _id: 'staff-1', puid: 'staff-1', affiliation: ['staff'] };
const taUser = {
  _id: 'ta-1',
  puid: 'ta-1',
  affiliation: ['student', 'staff'],
  staffViaTaPromotion: true,
};

const TA_PAGES = ['dashboard', 'courseMaterials', 'questionGeneration', 'questionBank'];

beforeEach(() => {
  jest.clearAllMocks();
  settingsService.getSettings.mockResolvedValue({});
});

describe('which stored map wins', () => {
  it('lets a person setting beat the role default', async () => {
    settingsService.getSettings.mockResolvedValue({
      permissionDefaults: { instructor: { questionBank: false } },
    });
    getUserCourseMembership.mockResolvedValue({ permissions: { questionBank: true } });
    await expect(hasCoursePermission(faculty, COURSE_ID, 'questionBank')).resolves.toBe(true);
  });

  it('uses the role default when the person has no setting for the key', async () => {
    settingsService.getSettings.mockResolvedValue({
      permissionDefaults: { instructor: { questionBank: false } },
    });
    getUserCourseMembership.mockResolvedValue({ permissions: { courseMaterials: false } });
    await expect(hasCoursePermission(faculty, COURSE_ID, 'questionBank')).resolves.toBe(false);
    await expect(hasCoursePermission(faculty, COURSE_ID, 'courseMaterials')).resolves.toBe(false);
    await expect(hasCoursePermission(faculty, COURSE_ID, 'quizzes')).resolves.toBe(true);
  });

  it('keeps each role on its own default', async () => {
    settingsService.getSettings.mockResolvedValue({
      permissionDefaults: { instructor: {}, staff: { quizScores: false }, ta: { questionBank: false } },
    });
    getUserCourseMembership.mockResolvedValue({ userId: 'staff-1' });
    await expect(hasCoursePermission(samlStaff, COURSE_ID, 'quizScores')).resolves.toBe(false);
    getUserCourseMembership.mockResolvedValue({ userId: 'prof-1' });
    await expect(hasCoursePermission(faculty, COURSE_ID, 'quizScores')).resolves.toBe(true);
    getUserCourseMembership.mockResolvedValue({ courseRole: 'ta' });
    await expect(hasCoursePermission(taUser, COURSE_ID, 'questionBank')).resolves.toBe(false);
    await expect(hasCoursePermission(taUser, COURSE_ID, 'dashboard')).resolves.toBe(true);
  });

  it('never opens a key to a role it is closed to, whatever is stored', async () => {
    settingsService.getSettings.mockResolvedValue({ permissionDefaults: { ta: { quizzes: true } } });
    getUserCourseMembership.mockResolvedValue({ courseRole: 'ta', permissions: { users: true } });
    await expect(hasCoursePermission(taUser, COURSE_ID, 'quizzes')).resolves.toBe(false);
    await expect(hasCoursePermission(taUser, COURSE_ID, 'users')).resolves.toBe(false);
    await expect(hasCoursePermission(taUser, COURSE_ID, 'settings')).resolves.toBe(false);
  });
});

describe('data saved before per-role defaults', () => {
  it('reads no defaults from the old co-instructor map, which is moved at startup', () => {
    const settings = { coInstructorPermissions: { questionBank: false } };
    expect(roleDefaultLayer(COURSE_ROLES.INSTRUCTOR, settings)).toEqual({});
    expect(
      roleDefaultLayer(COURSE_ROLES.STAFF, { permissionDefaults: { staff: { quizzes: false } } })
    ).toEqual({ quizzes: false });
  });

  it('reads an old TA map as that TA’s own settings', async () => {
    expect(personalLayer(COURSE_ROLES.TA, { taPermissions: { questionBank: false } })).toEqual({
      questionBank: false,
    });
    expect(
      personalLayer(COURSE_ROLES.TA, { permissions: {}, taPermissions: { questionBank: false } })
    ).toEqual({});
    getUserCourseMembership.mockResolvedValue({ courseRole: 'ta', taPermissions: { questionBank: false } });
    await expect(hasCoursePermission(taUser, COURSE_ID, 'questionBank')).resolves.toBe(false);
  });
});

describe('sanitizePermissionMap', () => {
  it('keeps booleans for keys the role can hold', () => {
    expect(sanitizePermissionMap('ta', { questionBank: false, dashboard: true })).toEqual({
      questionBank: false,
      dashboard: true,
    });
    expect(sanitizePermissionMap('instructor', { approveQuestions: false })).toEqual({
      approveQuestions: false,
    });
    expect(sanitizePermissionMap('staff', {})).toEqual({});
  });

  it('refuses keys the role can never hold', () => {
    expect(sanitizePermissionMap('ta', { settings: true })).toBeNull();
    expect(sanitizePermissionMap('staff', { approveQuestions: true })).toBeNull();
    expect(sanitizePermissionMap('instructor', { managePermissions: true })).toBeNull();
    expect(sanitizePermissionMap('instructor', { isAdmin: true })).toBeNull();
  });

  it('refuses anything that is not a map of booleans, and roles that cannot be edited', () => {
    expect(sanitizePermissionMap('ta', { questionBank: 'no' })).toBeNull();
    expect(sanitizePermissionMap('ta', null)).toBeNull();
    expect(sanitizePermissionMap('ta', ['questionBank'])).toBeNull();
    expect(sanitizePermissionMap('owner', {})).toBeNull();
    expect(sanitizePermissionMap('admin', {})).toBeNull();
  });
});

describe('sanitizePermissionDefaults', () => {
  it('checks each role map against its own role', () => {
    expect(
      sanitizePermissionDefaults({
        instructor: { approveQuestions: false },
        staff: { quizScores: false },
        ta: { questionBank: false },
      })
    ).toEqual({
      instructor: { approveQuestions: false },
      staff: { quizScores: false },
      ta: { questionBank: false },
    });
    expect(sanitizePermissionDefaults({ ta: { quizzes: true } })).toBeNull();
    expect(sanitizePermissionDefaults({ owner: {} })).toBeNull();
    expect(sanitizePermissionDefaults('everything')).toBeNull();
  });
});

describe('hasCoursePermission for TAs', () => {
  it('allows faculty who are members of the course', async () => {
    getUserCourseMembership.mockResolvedValue({ userId: 'prof-1', courseId: COURSE_ID });
    await expect(hasCoursePermission(faculty, COURSE_ID, 'questionBank')).resolves.toBe(true);
  });

  it.each([
    ['faculty', faculty],
    ['SAML staff', samlStaff],
    ['a promoted TA from another course', taUser],
  ])('refuses %s who are not members of the course', async (_label, user) => {
    getUserCourseMembership.mockResolvedValue(null);
    await expect(hasCoursePermission(user, COURSE_ID, 'questionGeneration')).resolves.toBe(false);
  });

  it('allows an app administrator in any course', async () => {
    const previous = process.env.APP_ADMINISTRATOR;
    process.env.APP_ADMINISTRATOR = 'admin-1';
    try {
      await expect(
        hasCoursePermission({ _id: 'admin-1', puid: 'admin-1' }, COURSE_ID, 'users')
      ).resolves.toBe(true);
      expect(getUserCourseMembership).not.toHaveBeenCalled();
    } finally {
      if (previous === undefined) delete process.env.APP_ADMINISTRATOR;
      else process.env.APP_ADMINISTRATOR = previous;
    }
  });

  it('gives a TA with nothing stored every page TAs can hold, and nothing else', async () => {
    getUserCourseMembership.mockResolvedValue({ courseRole: 'ta' });
    for (const key of PERMISSION_KEYS) {
      await expect(hasCoursePermission(taUser, COURSE_ID, key)).resolves.toBe(TA_PAGES.includes(key));
    }
  });

  it('allows a page once it is opened to TAs', async () => {
    const release = grantTaPage('quizScores');
    try {
      getUserCourseMembership.mockResolvedValue({ courseRole: 'ta' });
      await expect(hasCoursePermission(taUser, COURSE_ID, 'quizScores')).resolves.toBe(true);
    } finally {
      release();
    }
  });

  it('denies when user or course is missing', async () => {
    await expect(hasCoursePermission(null, COURSE_ID, 'users')).resolves.toBe(false);
    await expect(hasCoursePermission(taUser, null, 'users')).resolves.toBe(false);
  });
});

describe('migrateTaPermissionMaps', () => {
  const isTaKey = (key) => isOpenToRole(COURSE_ROLES.TA, key);

  const fakeDb = (rows) => {
    const updates = [];
    const collection = {
      find: jest.fn(() => ({ toArray: async () => rows })),
      updateOne: jest.fn(async (filter, update) => updates.push([filter._id, update])),
    };
    return { db: { collection: () => collection }, updates };
  };

  it('keeps only the pages switched off, so TAs follow the default for the rest', async () => {
    const { db, updates } = fakeDb([
      {
        _id: 'a',
        taPermissions: { dashboard: true, questionBank: false, courseMaterials: true, quizzes: false },
      },
      { _id: 'b', taPermissions: { dashboard: true, questionBank: true } },
      { _id: 'c', taPermissions: { questionBank: false }, permissions: { dashboard: false } },
    ]);

    await expect(migrateTaPermissionMaps(db, isTaKey)).resolves.toBe(3);

    expect(updates).toEqual([
      ['a', { $set: { permissions: { questionBank: false } }, $unset: { taPermissions: '' } }],
      ['b', { $unset: { taPermissions: '' } }],
      // Saved by the new editor already: its own settings stand.
      ['c', { $unset: { taPermissions: '' } }],
    ]);
  });

  it('does nothing when no old maps are left', async () => {
    const { db, updates } = fakeDb([]);
    await expect(migrateTaPermissionMaps(db, isTaKey)).resolves.toBe(0);
    expect(updates).toEqual([]);
  });
});

describe('migrateCoInstructorPermissions', () => {
  const keepFor = (role, map) =>
    Object.fromEntries(
      Object.entries(map).filter(([key, value]) => typeof value === 'boolean' && isOpenToRole(role, key))
    );

  const fakeDb = (rows, savedFor = []) => {
    const writes = [];
    const collection = {
      find: jest.fn(() => ({ toArray: async () => rows })),
      findOne: jest.fn(async ({ courseId }) => (savedFor.includes(courseId) ? { value: '{}' } : null)),
      updateOne: jest.fn(async (filter, update) => writes.push(['set', filter.courseId, JSON.parse(update.$set.value)])),
      deleteOne: jest.fn(async ({ _id }) => writes.push(['delete', _id])),
    };
    return { db: { collection: () => collection }, writes };
  };

  it('turns the old map into per-role defaults, keeping what each role can hold', async () => {
    const { db, writes } = fakeDb([
      { _id: 'row-1', courseId: 'c1', value: JSON.stringify({ questionBank: false, approveQuestions: false, junk: 'x' }) },
    ]);

    await expect(migrateCoInstructorPermissions(db, keepFor)).resolves.toBe(1);

    expect(writes).toEqual([
      ['set', 'c1', {
        instructor: { questionBank: false, approveQuestions: false },
        // Staff can never approve, so that switch is not carried over.
        staff: { questionBank: false },
        ta: {},
      }],
      ['delete', 'row-1'],
    ]);
  });

  it('keeps defaults a course already saved, and still removes the old row', async () => {
    const { db, writes } = fakeDb([{ _id: 'row-2', courseId: 'c2', value: '{"questionBank":false}' }], ['c2']);
    await migrateCoInstructorPermissions(db, keepFor);
    expect(writes).toEqual([['delete', 'row-2']]);
  });

  it('treats a corrupt old map as empty', async () => {
    const { db, writes } = fakeDb([{ _id: 'row-3', courseId: 'c3', value: '{not json' }]);
    await migrateCoInstructorPermissions(db, keepFor);
    expect(writes[0]).toEqual(['set', 'c3', { instructor: {}, staff: {}, ta: {} }]);
  });
});
