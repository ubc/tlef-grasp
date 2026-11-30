// Section ownership writes (issue #187): adding a section never replaces an
// existing owner, and a takeover flags the section's LMS link for the new
// owner to confirm.
jest.mock('../../src/services/database', () => ({ connect: jest.fn() }));

const databaseService = require('../../src/services/database');
const { upsertCourseSection, transferSectionOwner } = require('../../src/services/course-section');

const COURSE_ID = '507f1f77bcf86cd799439011';
const USER_ID = '507f191e810c19729de860ea';

describe('course-section ownership', () => {
  let collection;

  beforeEach(() => {
    collection = { updateOne: jest.fn().mockResolvedValue({ matchedCount: 1 }) };
    databaseService.connect.mockResolvedValue({ collection: jest.fn(() => collection) });
  });

  afterEach(() => jest.clearAllMocks());

  describe('upsertCourseSection', () => {
    it('sets the owner only on insert, or on a section that has none', async () => {
      await upsertCourseSection(COURSE_ID, {
        sectionId: '101',
        sectionNumber: 'L01',
        academicPeriod: 'W2026',
        academicPeriodName: '2026W',
        owner: USER_ID,
      });

      const [[filter, upsert, options], [legacyFilter, legacyUpdate]] = collection.updateOne.mock.calls;
      expect(String(filter.courseId)).toBe(COURSE_ID);
      expect(filter.sectionId).toBe('101');
      expect(options).toEqual({ upsert: true });
      expect(upsert.$set).toEqual({ sectionNumber: 'L01', academicPeriod: 'W2026', academicPeriodName: '2026W' });
      expect(String(upsert.$setOnInsert.owner)).toBe(USER_ID);

      expect(legacyFilter).toEqual({ ...filter, owner: null });
      expect(String(legacyUpdate.$set.owner)).toBe(USER_ID);
    });

    it('writes no owner when none is given', async () => {
      await upsertCourseSection(COURSE_ID, { sectionId: '101', academicPeriod: 'W2026' });

      expect(collection.updateOne).toHaveBeenCalledTimes(1);
      const [, upsert] = collection.updateOne.mock.calls[0];
      expect(upsert.$setOnInsert).not.toHaveProperty('owner');
      expect(upsert.$set).not.toHaveProperty('owner');
    });
  });

  describe('transferSectionOwner', () => {
    const NOW = new Date('2026-11-30T12:00:00.000Z');

    it('sets the new owner and flags any LMS link for them to confirm', async () => {
      const moved = await transferSectionOwner(COURSE_ID, '101', USER_ID, { now: NOW });

      expect(moved).toBe(true);
      const [[filter, update], [linkFilter, linkUpdate]] = collection.updateOne.mock.calls;
      expect(String(update.$set.owner)).toBe(USER_ID);
      expect(update.$set.ownerChangedAt).toBe(NOW);
      expect(linkFilter).toEqual({ ...filter, lmsLink: { $exists: true } });
      expect(linkUpdate).toEqual({ $set: { 'lmsLink.ownerConfirmationPending': true } });
    });

    it('returns false for a section that does not exist', async () => {
      collection.updateOne.mockResolvedValue({ matchedCount: 0 });

      expect(await transferSectionOwner(COURSE_ID, '999', USER_ID)).toBe(false);
      expect(collection.updateOne).toHaveBeenCalledTimes(1);
    });
  });
});
