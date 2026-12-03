const databaseService = require('../../src/services/database');

describe('DatabaseService.createOrReplaceIndex', () => {
  it('replaces a legacy index when MongoDB reports conflicting options', async () => {
    const conflict = Object.assign(new Error('Index already exists with different specs'), {
      code: 86,
      codeName: 'IndexKeySpecsConflict',
    });
    const collection = {
      createIndex: jest.fn()
        .mockRejectedValueOnce(conflict)
        .mockResolvedValueOnce('userId_1_courseId_1_learningObjectiveId_1'),
      dropIndex: jest.fn().mockResolvedValue(undefined),
    };
    const keys = { userId: 1, courseId: 1, learningObjectiveId: 1 };
    const options = {
      name: 'userId_1_courseId_1_learningObjectiveId_1',
      unique: true,
      partialFilterExpression: { learningObjectiveId: { $type: 'objectId' } },
    };

    await databaseService.createOrReplaceIndex(collection, keys, options);

    expect(collection.dropIndex).toHaveBeenCalledWith(options.name);
    expect(collection.createIndex).toHaveBeenNthCalledWith(2, keys, options);
  });

  it('does not drop an index for unrelated database errors', async () => {
    const error = Object.assign(new Error('duplicate data'), { code: 11000 });
    const collection = {
      createIndex: jest.fn().mockRejectedValue(error),
      dropIndex: jest.fn(),
    };

    await expect(databaseService.createOrReplaceIndex(
      collection,
      { userId: 1 },
      { name: 'userId_1', unique: true }
    )).rejects.toBe(error);
    expect(collection.dropIndex).not.toHaveBeenCalled();
  });
});

describe('initializeCollections index definitions', () => {
  // Archiving a course is supposed to release its course code for reuse next
  // term. Filtering archived courses out of getCourseByCode is not enough on
  // its own: grasp_course carries a UNIQUE index on courseCode, so the INSERT
  // of the new shell would still fail with a duplicate-key error whatever the
  // application looked up first. The index has to exclude archived courses for
  // the release to be real.
  // Keyless by default: the app's Db is the raw driver Db. `encrypted` gives
  // the raw Db collections of its own, as the encryption wrapper does.
  const runInitializeCollections = async ({ encrypted = false, rawUserIndexes = [] } = {}) => {
    const collections = new Map();
    const collectionFor = (name) => {
      if (!collections.has(name)) {
        collections.set(name, {
          createIndex: jest.fn().mockResolvedValue(undefined),
          dropIndex: jest.fn().mockResolvedValue(undefined),
          updateMany: jest.fn().mockResolvedValue({ modifiedCount: 0 }),
          updateOne: jest.fn().mockResolvedValue({ modifiedCount: 0 }),
          // The startup move of old TA permission maps finds none.
          find: jest.fn(() => ({ toArray: jest.fn().mockResolvedValue([]) })),
          indexes: jest.fn().mockResolvedValue(rawUserIndexes),
        });
      }
      return collections.get(name);
    };
    const rawCollections = new Map();
    const rawCollectionFor = (name) => {
      if (!rawCollections.has(name)) {
        rawCollections.set(name, {
          createIndex: jest.fn().mockResolvedValue(undefined),
          indexes: jest.fn().mockResolvedValue(rawUserIndexes),
        });
      }
      return rawCollections.get(name);
    };

    const originalDb = databaseService.db;
    const originalRawDb = databaseService.rawDb;
    databaseService.db = { collection: jest.fn((name) => collectionFor(name)) };
    databaseService.rawDb = encrypted
      ? { collection: jest.fn((name) => rawCollectionFor(name)) }
      : databaseService.db;

    try {
      await databaseService.initializeCollections();
    } finally {
      databaseService.db = originalDb;
      databaseService.rawDb = originalRawDb;
    }
    collectionFor.raw = encrypted ? rawCollectionFor : collectionFor;
    return collectionFor;
  };

  describe('the unique PUID index', () => {
    let warn;
    beforeEach(() => {
      warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    });
    afterEach(() => warn.mockRestore());

    it('is built on the raw Db, which the encryption wrapper does not refuse', async () => {
      const collectionFor = await runInitializeCollections({ encrypted: true });

      expect(collectionFor.raw('grasp_user').createIndex).toHaveBeenCalledWith({ puid: 1 }, { unique: true });
      expect(collectionFor('grasp_user').createIndex).not.toHaveBeenCalledWith({ puid: 1 }, expect.anything());
    });

    it('warns when encryption is on and ensure-indexes has not built the blind index', async () => {
      await runInitializeCollections({ encrypted: true, rawUserIndexes: [{ key: { _id: 1 } }, { key: { puid: 1 } }] });

      expect(warn).toHaveBeenCalledWith(expect.stringMatching(/no index on puid__bidx/));
    });

    it('stays quiet once the blind index exists, or while encryption is off', async () => {
      await runInitializeCollections({ encrypted: true, rawUserIndexes: [{ key: { puid__bidx: 1 } }] });
      await runInitializeCollections();

      expect(warn).not.toHaveBeenCalledWith(expect.stringMatching(/puid__bidx/));
    });
  });

  it('makes courseCode unique across live courses only', async () => {
    const collectionFor = await runInitializeCollections();

    const courseIndexCalls = collectionFor('grasp_course').createIndex.mock.calls;
    const courseCodeCall = courseIndexCalls.find(
      ([keys]) => keys && keys.courseCode === 1
    );

    expect(courseCodeCall).toBeDefined();
    const [, options] = courseCodeCall;
    expect(options.unique).toBe(true);
    // Plain equality on an explicit `archived: false`. Neither `$ne: true` nor
    // `$exists: false` is expressible here — see the grammar test below — so
    // live courses carry the field explicitly and the backfill below fills it
    // in for shells created before that was true.
    expect(options.partialFilterExpression).toEqual({ archived: false });
  });

  it('backfills archived:false before building the courseCode index', async () => {
    const collectionFor = await runInitializeCollections();
    const course = collectionFor('grasp_course');

    // The partial filter only covers documents that carry `archived: false`.
    // Legacy shells predate the field, so without this backfill they drop out
    // of the index and their course codes stop being reserved at all.
    expect(course.updateMany).toHaveBeenCalledWith(
      { archived: { $exists: false } },
      { $set: { archived: false } }
    );
    expect(course.updateMany.mock.invocationCallOrder[0])
      .toBeLessThan(course.createIndex.mock.invocationCallOrder[0]);
  });

  // Importing the same Canvas file twice must not create a second material
  // (issue #141). The route checks first, but only an index holds against two
  // imports running at once.
  it('allows one material per LMS file per course, and leaves uploads unconstrained', async () => {
    const collectionFor = await runInitializeCollections();

    const lmsFileCall = collectionFor('grasp_material').createIndex.mock.calls.find(
      ([keys]) => keys && keys['lms.externalFileId'] === 1
    );

    expect(lmsFileCall).toBeDefined();
    const [keys, options] = lmsFileCall;
    expect(keys).toEqual({
      courseId: 1,
      'lms.provider': 1,
      'lms.instance': 1,
      'lms.externalFileId': 1,
    });
    expect(options.unique).toBe(true);
    // Uploads and pasted text have no `lms`; without the filter they would all
    // collide on the same missing key.
    expect(options.partialFilterExpression).toEqual({ 'lms.externalFileId': { $exists: true } });
  });

  // One Canvas assignment per quiz per section (issue #125): the claim that
  // precedes a create relies on this index refusing a second row.
  it('allows one LMS assignment row per quiz per section', async () => {
    const collectionFor = await runInitializeCollections();

    const call = collectionFor('grasp_quiz_lms_assignment').createIndex.mock.calls.find(
      ([keys]) => keys && keys.quizId === 1 && keys.courseSectionId === 1
    );

    expect(call).toBeDefined();
    expect(call[1]).toEqual({ unique: true });
  });

  // Re-importing a Canvas export (#140) finds what it created before by Canvas
  // ident, per course. Only imported rows carry `source`, so the indexes are
  // partial and every other document stays out of them.
  it.each([
    ['grasp_question', 'source.itemIdent', 'course_source_item'],
    ['grasp_objective', 'source.slotIdent', 'course_source_slot'],
    ['grasp_quiz', 'source.quizIdent', 'course_source_quiz'],
  ])('indexes %s by course and %s for imported rows only', async (collection, field, name) => {
    const collectionFor = await runInitializeCollections();

    const calls = collectionFor(collection).createIndex.mock.calls.filter(
      ([keys]) => keys && keys[field] === 1
    );

    expect(calls).toEqual([
      [
        { courseId: 1, [field]: 1 },
        { name, partialFilterExpression: { [field]: { $exists: true } } },
      ],
    ]);
  });

  // The Canvas importer locks a (course, Canvas quiz) while it commits (#140).
  // A worker that dies mid-import leaves its lock behind; the TTL index is
  // what removes it once its own expiresAt passes.
  it('expires Canvas import locks at their expiresAt', async () => {
    const collectionFor = await runInitializeCollections();

    expect(collectionFor('grasp_canvas_import_lock').createIndex.mock.calls).toEqual([
      [{ expiresAt: 1 }, { expireAfterSeconds: 0 }],
    ]);
  });

  // The suite above mocks createIndex, so MongoDB never parses these specs and
  // an unsupported operator sails through as a green test right up until it
  // throws CannotCreateIndex at boot. partialFilterExpression accepts only a
  // restricted grammar: equality, $exists:true, $type, $gt/$gte/$lt/$lte,
  // $and/$or/$in. Everything else -- $ne and $exists:false included, both of
  // which desugar to $not -- is rejected.
  it('uses only operators MongoDB permits in a partial filter', async () => {
    const collectionFor = await runInitializeCollections();
    const ALLOWED = new Set([
      '$exists', '$type', '$eq', '$gt', '$gte', '$lt', '$lte', '$and', '$or', '$in',
    ]);

    const walk = (node, path) => {
      if (Array.isArray(node)) return node.forEach((n) => walk(n, path));
      if (!node || typeof node !== 'object') return;
      for (const [key, value] of Object.entries(node)) {
        if (key.startsWith('$')) {
          expect(`${path}.${key}`).toBe(
            ALLOWED.has(key) ? `${path}.${key}` : `${path}: <unsupported operator ${key}>`
          );
          // $exists is only legal in its positive form.
          if (key === '$exists') expect(`${path}.$exists=${value}`).toBe(`${path}.$exists=true`);
        }
        walk(value, `${path}.${key}`);
      }
    };

    const specs = [];
    for (const name of [
      'grasp_course',
      'grasp_question',
      'grasp_objective',
      'grasp_quiz',
      'grasp_user',
      'grasp_user_course',
      'grasp_material',
    ]) {
      for (const [, options] of collectionFor(name).createIndex.mock.calls) {
        if (options?.partialFilterExpression) specs.push([name, options.partialFilterExpression]);
      }
    }

    expect(specs.length).toBeGreaterThan(0);
    specs.forEach(([name, pfe]) => walk(pfe, name));
  });
});
