/**
 * The TA permission map: which keys it holds, how a stored map expands, and
 * what an instructor may save (issue #80).
 *
 * The instructor grants or withholds individual pages per TA, stored on the
 * membership as `taPermissions` (a key -> boolean map, only `false` turns a
 * page off). TAs can only ever hold the keys shared/permission-catalog.json
 * opens to the 'ta' role; settings is never among them. Whether a TA may do
 * something is decided by utils/course-permissions.js like any other role.
 */

const {
  COURSE_ROLES,
  isOpenToRole,
  resolvePermission,
} = require('./course-permissions');

const TA_PERMISSION_KEYS = {
  DASHBOARD: 'dashboard',
  COURSE_MATERIALS: 'courseMaterials',
  QUESTION_GENERATION: 'questionGeneration',
  QUESTION_BANK: 'questionBank',
  QUIZZES: 'quizzes',
  QUIZ_SCORES: 'quizScores',
  QUESTION_FLAGS: 'questionFlags',
  USERS: 'users',
  MY_SECTIONS: 'mySections',
};

const ALL_TA_PERMISSION_KEYS = Object.values(TA_PERMISSION_KEYS);

// The pages a TA can be granted at all: the TA pages the catalog opens to the
// 'ta' role. An instructor may switch any of these off for a TA; nothing else
// can be switched on.
const TA_GRANTABLE_PERMISSION_KEYS = ALL_TA_PERMISSION_KEYS.filter((key) =>
  isOpenToRole(COURSE_ROLES.TA, key)
);

const isTaGrantable = (key) => isOpenToRole(COURSE_ROLES.TA, key);

// Course settings are never TA-accessible; not part of the configurable set.
const TA_SETTINGS_KEY = 'settings';

/**
 * Expand a stored (possibly partial or missing) permission map into the full
 * effective map for a TA. Keys outside TA_GRANTABLE_PERMISSION_KEYS are always
 * false; a grantable key missing from the map defaults to true.
 * @param {Object|null|undefined} stored - membership.taPermissions
 * @returns {Object} key -> boolean for every configurable key
 */
function getEffectiveTaPermissions(stored) {
  const effective = {};
  for (const key of ALL_TA_PERMISSION_KEYS) {
    effective[key] = resolvePermission(COURSE_ROLES.TA, key, [stored || {}]);
  }
  return effective;
}

/**
 * Validate an incoming permission map: only known keys, boolean values.
 * @param {*} permissions - Request payload
 * @returns {Object|null} A sanitized map, or null when invalid
 */
function sanitizeTaPermissions(permissions) {
  if (!permissions || typeof permissions !== 'object' || Array.isArray(permissions)) {
    return null;
  }
  const sanitized = {};
  for (const [key, value] of Object.entries(permissions)) {
    if (!ALL_TA_PERMISSION_KEYS.includes(key) || typeof value !== 'boolean') {
      return null;
    }
    sanitized[key] = value;
  }
  return sanitized;
}

module.exports = {
  TA_PERMISSION_KEYS,
  TA_SETTINGS_KEY,
  ALL_TA_PERMISSION_KEYS,
  TA_GRANTABLE_PERMISSION_KEYS,
  getEffectiveTaPermissions,
  sanitizeTaPermissions,
};
