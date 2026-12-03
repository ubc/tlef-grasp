const { MongoClient, GridFSBucket } = require("mongodb");
const {
  assertKeysAvailable,
  createEncryptedDb,
  validateEncryptionConfig,
} = require("@ubc/genai-toolkit-encryption");
const encryptionConfig = require("./encryption.config.cjs");

// The variable encryption.config.cjs reads the data key from. Field
// encryption is on exactly when it is set.
const ENCRYPTION_KEY_ENV = "GRASP_DATA_ENCRYPTION_KEY";
// Written the first time a database is used with the key on. A server
// started on that database without the key refuses to run, rather than
// reading ciphertext as data and writing plaintext next to it.
const ENCRYPTION_MARKER_COLLECTION = "grasp_field_encryption";
const ENCRYPTION_MARKER_ID = "field-encryption";

function isEncryptionKeySet(env = process.env) {
  const key = env[ENCRYPTION_KEY_ENV];
  return typeof key === "string" && key.trim() !== "";
}

class DatabaseService {
  constructor() {
    this.client = null;
    this.rawDb = null;
    this.db = null;
    this.isConnected = false;
    this.connectionUri = null;
  }

  async connect() {
    if ( null !== this.db ) {
      return this.db;
    }
    
    // Validate required environment variables
    const dbName = process.env.MONGODB_DB_NAME || "grasp_db";

    // Construct MongoDB URI
    const mongodbUri = process.env.MONGODB_URI;

    // Connection options with shorter timeout for faster fallback
    const connectionOptions = {
      connectTimeoutMS: 5000,
      serverSelectionTimeoutMS: 5000,
    };

    try {
      console.log("Attempting to connect to MongoDB...");
      this.client = new MongoClient(mongodbUri, connectionOptions);
      await this.client.connect();
      this.rawDb = this.client.db(dbName);
      this.db = await this.wrapForEncryption(this.rawDb);
      this.isConnected = true;
      this.connectionUri = mongodbUri;
      
      console.log("✅ Successfully connected to MongoDB");

      // In cluster mode only the first worker builds/migrates indexes
      // (server.js sets this flag when forking) — the createOrReplaceIndex
      // drop/recreate path is not safe to run concurrently.
      if (process.env.GRASP_SKIP_INDEX_INIT !== "1") {
        await this.initializeCollections();
      }

      return this.db;
    } catch (error) {
      console.error("❌ Error connecting to MongoDB:", error.message);
      // Close the failed connection attempt
      if (this.client) {
        try {
          await this.client.close();
        } catch (closeError) {
          // Ignore close errors
        }
        this.client = null;
      }
      this.rawDb = null;
      this.isConnected = false;
      throw error;
    }
  }

  async initializeCollections() {
    try {
      // On the raw handle: the encryption wrapper refuses an index on an
      // encrypted field. It keeps PUIDs unique while encryption is off and
      // among rows stored before it was turned on. With encryption on, the
      // unique blind index on puid__bidx does that job; the toolkit's
      // ensure-indexes command creates it, never the app.
      await this.rawDb.collection("grasp_user").createIndex({ puid: 1 }, { unique: true });
      if (this.db !== this.rawDb) await this.warnIfPuidBlindIndexMissing();
      // LMS accounts synced from a roster (one per provider + instance). Not
      // unique: the sync service moves an identity between users itself.
      await this.db.collection("grasp_user").createIndex({
        "lmsAccounts.provider": 1,
        "lmsAccounts.instance": 1,
        "lmsAccounts.externalUserId": 1,
      });
      // Roster syncs used to copy the LMS's SIS id and names into each entry.
      // Nothing reads them, so they are no longer stored, and entries written
      // before that lose them here. The login id stays (grade CSV).
      const droppedLmsAccountFields = ["sisUserId", "name", "sortableName"];
      await this.db.collection("grasp_user").updateMany(
        { $or: droppedLmsAccountFields.map((field) => ({ [`lmsAccounts.${field}`]: { $exists: true } })) },
        { $unset: Object.fromEntries(droppedLmsAccountFields.map((field) => [`lmsAccounts.$[].${field}`, ""])) }
      );
      // TA permission maps used to be saved whole; keep only the pages each
      // TA has switched off, so they follow the course TA default for the
      // rest (issue #80). Required here: user-course requires this module.
      // Likewise the single co-instructor map becomes per-role defaults.
      // A failure here must not stop the indexes below; until it succeeds the
      // resolver still reads old TA maps, and courses with an unmoved
      // co-instructor map fall back to the catalogue defaults.
      try {
        const { migrateTaPermissionMaps } = require("./user-course");
        const { migrateCoInstructorPermissions } = require("./settings");
        const catalog = require("../../shared/permission-catalog.json");
        const holds = (role, key) =>
          catalog.permissions.some((perm) => perm.key === key && perm.roles.includes(role));
        await migrateTaPermissionMaps(this.db, (key) => holds("ta", key));
        await migrateCoInstructorPermissions(this.db, (role, map) =>
          Object.fromEntries(
            Object.entries(map || {}).filter(
              ([key, value]) => typeof value === "boolean" && holds(role, key)
            )
          )
        );
      } catch (error) {
        console.error("❌ Error moving stored permission maps:", error);
      }
      // Course codes are unique among LIVE courses only. Archiving releases a
      // course's code so next term's shell can reuse it — a plain unique index
      // would defeat that with a duplicate-key error at insert, no matter what
      // the application-level lookups filter on.
      //
      // The filter has to be plain equality on an explicit `archived: false`.
      // partialFilterExpression accepts only a restricted grammar (equality,
      // $exists:true, $type, the range operators, $and/$or/$in), so the two
      // ways of saying "not archived" that match how the app queries —
      // `$ne: true` and `$exists: false` — are both rejected at index build:
      // each desugars to $not. Hence the backfill: live courses carry the
      // field explicitly so equality can select them.
      //
      // It must run BEFORE the index build. Documents without `archived` fall
      // outside the partial filter, so a shell created before this migration
      // would stop reserving its course code entirely.
      await this.db.collection("grasp_course").updateMany(
        { archived: { $exists: false } },
        { $set: { archived: false } }
      );
      // createOrReplaceIndex upgrades the plain unique courseCode_1 index that
      // existing databases already carry.
      await this.createOrReplaceIndex(
        this.db.collection("grasp_course"),
        { courseCode: 1 },
        {
          name: "courseCode_1",
          unique: true,
          partialFilterExpression: { archived: false },
        }
      );
      try {
        await this.db.collection("grasp_course").dropIndex("campus_1_courseSubject_1_courseNumber_1");
      } catch (e) {
        // Legacy compound index didn't exist — fine.
      }
      await this.db.collection("grasp_question").createIndex({ questionTitle: 1 });
      await this.db.collection("grasp_question").createIndex({ courseId: 1, granularObjectiveId: 1 });
      await this.db.collection("grasp_user_course").createIndex({ userId: 1, courseId: 1 }, { unique: true });
      // Append-only record of who granted, changed, or revoked a person's
      // course access (issue #115). Always read newest-first per course.
      await this.db.collection("grasp_course_access_log").createIndex({ courseId: 1, createdAt: -1 });
      await this.db.collection("grasp_material").createIndex({ sourceId: 1 }, { unique: true });
      // One material per LMS file per course: importing the same Canvas file
      // twice (a double submit, two instructors at once) must not create a
      // second copy. Uploads and pasted text carry no `lms` and are not indexed.
      await this.db.collection("grasp_material").createIndex(
        { courseId: 1, "lms.provider": 1, "lms.instance": 1, "lms.externalFileId": 1 },
        {
          name: "course_lms_file_unique",
          unique: true,
          partialFilterExpression: { "lms.externalFileId": { $exists: true } },
        }
      );
      await this.db.collection("grasp_objective").createIndex({ parent: 1 });
      await this.db.collection("grasp_objective_material").createIndex({ objectiveId: 1, materialId: 1 }, { unique: true });
      await this.db.collection("grasp_objective_material").createIndex({ objectiveId: 1 });
      await this.db.collection("grasp_objective_material").createIndex({ materialId: 1 });
      await this.db.collection("grasp_quiz").createIndex({ courseId: 1 });
      await this.db.collection("grasp_quiz_question").createIndex({ quizId: 1, questionId: 1 }, { unique: true });
      await this.db.collection("grasp_quiz_question").createIndex({ quizId: 1 });
      await this.db.collection("grasp_quiz_question").createIndex({ questionId: 1 });
      // One report per student/question. The unique index makes the upsert in
      // quiz-question-flag safe even when a student submits twice at once.
      await this.db.collection("grasp_quiz_question_flag").createIndex(
        { courseId: 1, quizId: 1, questionId: 1, studentId: 1 },
        { unique: true }
      );
      await this.db.collection("grasp_quiz_question_flag").createIndex({ courseId: 1, status: 1, updatedAt: -1 });
      await this.db.collection("grasp_achievement").createIndex({ userId: 1, quizId: 1, type: 1 }, { unique: true });
      await this.db.collection("grasp_achievement").createIndex({ userId: 1 });
      await this.db.collection("grasp_achievement").createIndex({ courseId: 1 });
      await this.db.collection("grasp_achievement").createIndex({ type: 1 });
      // --- Student Performance & Attempt Tracking ---
      
      // 1. Audit Log: Tracks every individual attempt
      //
      // First-answer-wins is enforced by this unique index: concurrent checks
      // for the same user/quiz/question (double-click, retry, second tab) make
      // the losing insert fail with E11000 instead of creating a duplicate
      // attempt that would inflate the quiz score. Guarded separately because
      // a pre-existing database with duplicate attempts would otherwise abort
      // creation of every index below.
      try {
        await this.db.collection("grasp_student_attempt").createIndex(
          { userId: 1, quizId: 1, questionId: 1 },
          { unique: true }
        );
      } catch (error) {
        console.error(
          "❌ Could not create unique attempt index (duplicate attempts already exist?). " +
          "Deduplicate grasp_student_attempt on (userId, quizId, questionId) and restart:",
          error.message
        );
      }
      await this.db.collection("grasp_student_attempt").createIndex({ userId: 1 });
      await this.db.collection("grasp_student_attempt").createIndex({ quizId: 1 });
      await this.db.collection("grasp_student_attempt").createIndex({ questionId: 1 });
      await this.db.collection("grasp_student_attempt").createIndex({ learningObjectiveId: 1 });
      await this.db.collection("grasp_student_attempt").createIndex({ userId: 1, learningObjectiveId: 1 });
      // New compound indexes for efficient lookups at scale
      await this.db.collection("grasp_student_attempt").createIndex({ userId: 1, courseId: 1 });
      await this.db.collection("grasp_student_attempt").createIndex({ userId: 1, quizId: 1 });
      await this.db.collection("grasp_student_attempt").createIndex({ isFirstAttempt: 1 });

      // 2. Mastery State: Tracks current level/status per objective.
      //
      // A granular-only row has learningObjectiveId=null. A normal unique
      // compound index treats that null as a value, so the second granular
      // objective for the same student/course used to fail with E11000. Use
      // partial unique indexes so each objective namespace is unique only when
      // its identifier is actually present. createOrReplaceIndex also upgrades
      // the legacy indexes in existing databases at startup.
      const performanceCollection = this.db.collection("grasp_student_performance");
      await this.createOrReplaceIndex(
        performanceCollection,
        { userId: 1, courseId: 1, learningObjectiveId: 1 },
        {
          name: "userId_1_courseId_1_learningObjectiveId_1",
          unique: true,
          partialFilterExpression: { learningObjectiveId: { $type: "objectId" } },
        }
      );
      await this.createOrReplaceIndex(
        performanceCollection,
        { userId: 1, courseId: 1, granularObjectiveId: 1 },
        {
          name: "userId_1_courseId_1_granularObjectiveId_1",
          unique: true,
          partialFilterExpression: { granularObjectiveId: { $type: "objectId" } },
        }
      );
      await this.db.collection("grasp_student_performance").createIndex({ needsRemediation: 1 });
    
      // 3. Quiz Score: Tracks the score of the FIRST attempt per student per quiz
      await this.db.collection("grasp_quiz_score").createIndex({ userId: 1, quizId: 1 }, { unique: true });
      await this.db.collection("grasp_quiz_score").createIndex({ courseId: 1 });
      await this.db.collection("grasp_quiz_session").createIndex({ userId: 1, quizId: 1 }, { unique: true });

      // --- Per-Section Quiz Scheduling ---
      await this.db.collection("grasp_quiz_section_schedule").createIndex({ quizId: 1, courseSectionId: 1 }, { unique: true });
      await this.db.collection("grasp_quiz_section_schedule").createIndex({ courseSectionId: 1 });
      // One LMS assignment per quiz per section (issue #125). The unique index
      // is what makes claiming a row before creating in Canvas safe: two
      // simultaneous requests cannot both create an assignment.
      await this.db.collection("grasp_quiz_lms_assignment").createIndex({ quizId: 1, courseSectionId: 1 }, { unique: true });
      await this.db.collection("grasp_quiz_lms_assignment").createIndex({ courseSectionId: 1 });

      // --- Course Section Tracking ---
      await this.db.collection("grasp_course_section").createIndex({ courseId: 1, sectionId: 1 }, { unique: true });
      await this.db.collection("grasp_user_course_section").createIndex({ userId: 1, courseId: 1, sectionId: 1 }, { unique: true });
      await this.db.collection("grasp_user_course_section").createIndex({ courseId: 1, sectionId: 1 });

      // --- Canvas import provenance (#140) ---
      // Re-importing an export finds what it created before by Canvas ident,
      // per course. Only imported rows carry `source`, so the indexes are
      // partial and leave every other document out.
      await this.createOrReplaceIndex(
        this.db.collection("grasp_question"),
        { courseId: 1, "source.itemIdent": 1 },
        {
          name: "course_source_item",
          partialFilterExpression: { "source.itemIdent": { $exists: true } },
        }
      );
      await this.createOrReplaceIndex(
        this.db.collection("grasp_objective"),
        { courseId: 1, "source.slotIdent": 1 },
        {
          name: "course_source_slot",
          partialFilterExpression: { "source.slotIdent": { $exists: true } },
        }
      );
      await this.createOrReplaceIndex(
        this.db.collection("grasp_quiz"),
        { courseId: 1, "source.quizIdent": 1 },
        {
          name: "course_source_quiz",
          partialFilterExpression: { "source.quizIdent": { $exists: true } },
        }
      );
      // One commit per Canvas quiz per course at a time: the importer inserts a
      // lock keyed by both. MongoDB removes a lock once its expiresAt passes,
      // so a worker that dies mid-import does not block that quiz for good.
      await this.db.collection("grasp_canvas_import_lock").createIndex(
        { expiresAt: 1 },
        { expireAfterSeconds: 0 }
      );

      // --- SAML request-ID cache ---
      await this.createSamlRequestIndexes(this.db);

      console.log("✅ MongoDB collections initialized");
    } catch (error) {
      console.error("❌ Error initializing collections:", error);
    }
  }

  /**
   * TTL index for the shared SAML request-ID cache. Ten minutes covers a CWL
   * login including a Duo prompt; node-saml's own 8-hour default would leave
   * consumed IDs lying around far longer than they are useful.
   */
  async createSamlRequestIndexes(db) {
    await db.collection("grasp_saml_request").createIndex(
      { createdAt: 1 },
      { expireAfterSeconds: 600 }
    );
  }

  async createOrReplaceIndex(collection, keys, options) {
    try {
      await collection.createIndex(keys, options);
    } catch (error) {
      // MongoDB reports IndexOptionsConflict when an index with this generated
      // name already exists with the old options. Replace only that known
      // index; propagate duplicate-data and other migration failures.
      const isKnownIndexConflict = [85, 86].includes(error?.code)
        || ["IndexOptionsConflict", "IndexKeySpecsConflict"].includes(error?.codeName);
      if (!isKnownIndexConflict) {
        throw error;
      }
      await collection.dropIndex(options.name);
      await collection.createIndex(keys, options);
    }
  }

  async disconnect() {
    if (this.client) {
      await this.client.close();
      this.isConnected = false;
      console.log("✅ Disconnected from MongoDB");
    }
  }

  /**
   * The Db the app uses. With GRASP_DATA_ENCRYPTION_KEY set, the fields in
   * encryption.config.cjs are encrypted on write and decrypted on read, and
   * every other collection comes back as an ordinary driver collection.
   * Without it, the plain driver Db, unless this database has already been
   * used with the key.
   */
  async wrapForEncryption(rawDb) {
    const markers = rawDb.collection(ENCRYPTION_MARKER_COLLECTION);
    if (!isEncryptionKeySet()) {
      const marker = await markers.findOne({ _id: ENCRYPTION_MARKER_ID });
      if (marker) {
        const since = marker.enabledAt instanceof Date ? ` since ${marker.enabledAt.toISOString()}` : "";
        throw new Error(
          `${ENCRYPTION_KEY_ENV} is not set, but this database has held field-encrypted data${since}. ` +
          "Set the key it was encrypted with."
        );
      }
      return rawDb;
    }

    const protectedDb = await createEncryptedDb(rawDb, encryptionConfig);
    try {
      await markers.updateOne(
        { _id: ENCRYPTION_MARKER_ID },
        { $setOnInsert: { enabledAt: new Date() } },
        { upsert: true }
      );
    } catch (error) {
      // Another worker recorded it first.
      if (error?.code !== 11000) throw error;
    }
    return protectedDb;
  }

  /**
   * Checked at boot, without touching MongoDB. No key: field encryption is
   * off, which is logged. A malformed key throws, so the server can refuse to
   * start instead of failing every request on the lazy connection.
   *
   * @returns {Promise<boolean>} whether field encryption is on
   */
  async checkEncryptionKey() {
    if (!isEncryptionKeySet()) {
      console.warn(
        `⚠️ ${ENCRYPTION_KEY_ENV} is not set: field-level encryption is off, ` +
        "and the fields in encryption.config.cjs are stored as plaintext."
      );
      return false;
    }
    await assertKeysAvailable(validateEncryptionConfig(encryptionConfig));
    return true;
  }

  /**
   * With encryption on, one row per PUID rests on the unique index the
   * toolkit's ensure-indexes command builds on puid__bidx. Until an operator
   * has run it, say so at every boot.
   */
  async warnIfPuidBlindIndexMissing() {
    const indexes = await this.rawDb.collection("grasp_user").indexes();
    if (!indexes.some((index) => index.key && "puid__bidx" in index.key)) {
      console.warn(
        "⚠️ grasp_user has no index on puid__bidx: run the encryption CLI's ensure-indexes " +
        "so a PUID cannot be stored twice."
      );
    }
  }

  /**
   * GridFS needs a real driver Db, which the encrypted wrapper is not. The
   * images bucket holds no encrypted fields; never use this for a collection
   * listed in encryption.config.cjs.
   */
  async gridFSBucket(bucketName) {
    await this.connect();
    return new GridFSBucket(this.rawDb, { bucketName });
  }

  getCollection(name) {
    if (!this.isConnected) {
      throw new Error("Database not connected");
    }
    return this.db.collection(name);
  }

  getConnectionInfo() {
    return {
      connected: this.isConnected,
      connectionType: this.connectionType,
      uri: this.connectionUri
        ? this.connectionUri.replace(/\/\/[^:]+:[^@]+@/, "//***:***@") // Mask credentials
        : null,
    };
  }
}

// Create singleton instance
const databaseService = new DatabaseService();

module.exports = databaseService;
