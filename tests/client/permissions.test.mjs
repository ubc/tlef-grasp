// The client's permission module (client/src/lib/permissions.js). The server
// resolves every key and the client only reads the result, so these tests
// check that the client's lists come from shared/permission-catalog.json and
// that every key the client names is one the server knows.

import { describe, it, expect } from '@jest/globals';
import { createRequire } from 'module';
import { readdirSync, readFileSync } from 'fs';
import { join, relative } from 'path';
import { fileURLToPath } from 'url';
import {
  PERMISSION_KEYS,
  PAGE_PERMISSIONS,
  PATH_PERMISSION,
  CO_INSTRUCTOR_PERMISSIONS,
  TA_GRANTABLE_PERMISSION_KEYS,
  TA_GRANTABLE_PERMISSIONS,
  TA_PERMISSION_PRESETS,
  isOpenToRole,
  isTaGrantable,
  permissionChecker,
  firstAllowedPath,
} from '../../client/src/lib/permissions.js';

const require = createRequire(import.meta.url);
const server = require('../../src/utils/course-permissions.js');

describe('catalogue', () => {
  it('gives the client the same keys as the server', () => {
    expect(PERMISSION_KEYS).toEqual(server.PERMISSION_KEYS);
  });

  it('opens keys to the same roles as the server', () => {
    for (const role of ['owner', 'admin', 'instructor', 'staff', 'ta', null]) {
      for (const key of PERMISSION_KEYS) {
        expect([role, key, isOpenToRole(role, key)]).toEqual([role, key, server.isOpenToRole(role, key)]);
      }
    }
  });

  it('names a catalogue key for every page and co-instructor toggle', () => {
    for (const { key } of [...PAGE_PERMISSIONS, ...CO_INSTRUCTOR_PERMISSIONS]) {
      expect(PERMISSION_KEYS).toContain(key);
    }
  });

  it('only offers co-instructor toggles that instructors can hold', () => {
    for (const { key } of CO_INSTRUCTOR_PERMISSIONS) {
      expect(isOpenToRole('instructor', key)).toBe(true);
    }
  });
});

describe('permissionChecker', () => {
  const permissions = { courseMaterials: true, questionBank: false };

  it('passes only keys the server sent as true', () => {
    const can = permissionChecker({ permissions, isLoading: false });
    expect(can('courseMaterials')).toBe(true);
    expect(can('questionBank')).toBe(false);
    expect(can('settings')).toBe(false);
  });

  it('allows known keys while the lookup is loading, so nav does not flicker', () => {
    const can = permissionChecker({ permissions: null, isLoading: true });
    expect(can('settings')).toBe(true);
  });

  it('refuses everything when there is no answer', () => {
    const can = permissionChecker({ permissions: null, isLoading: false });
    expect(PERMISSION_KEYS.some(can)).toBe(false);
  });

  it('refuses a key the catalogue does not have, even while loading', () => {
    expect(permissionChecker({ permissions: { typo: true }, isLoading: false })('typo')).toBe(false);
    expect(permissionChecker({ permissions: null, isLoading: true })('typo')).toBe(false);
  });
});

describe('pages', () => {
  it('maps each instructor path to its key', () => {
    expect(PATH_PERMISSION['/my-sections']).toBe('mySections');
    expect(PATH_PERMISSION['/analytics']).toBe('analytics');
    expect(PATH_PERMISSION['/settings']).toBe('settings');
  });

  it('sends someone to their first open page, or the student dashboard', () => {
    const only = (...keys) => (key) => keys.includes(key);
    expect(firstAllowedPath(only('dashboard', 'questionBank'))).toBe('/dashboard');
    expect(firstAllowedPath(only('questionBank'))).toBe('/question-bank');
    expect(firstAllowedPath(only())).toBe('/student-dashboard');
  });
});

describe('TA grantable pages', () => {
  it('are the keys the catalogue opens to TAs', () => {
    expect(TA_GRANTABLE_PERMISSION_KEYS).toEqual([
      'dashboard',
      'courseMaterials',
      'questionGeneration',
      'questionBank',
    ]);
    expect(TA_GRANTABLE_PERMISSION_KEYS).toEqual(
      server.PERMISSION_KEYS.filter((key) => server.isOpenToRole('ta', key))
    );
  });

  it.each(['quizzes', 'quizScores', 'questionFlags', 'users', 'mySections', 'settings'])(
    'do not include %s',
    (key) => {
      expect(isTaGrantable(key)).toBe(false);
    }
  );

  it('are the only pages the instructor is offered', () => {
    expect(TA_GRANTABLE_PERMISSIONS.map((perm) => perm.key)).toEqual(TA_GRANTABLE_PERMISSION_KEYS);
  });

  it('offer no preset that grants a closed page, and no duplicate preset', () => {
    // Grader needs scores and flags; Content Assistant grants the same as Full.
    expect(TA_PERMISSION_PRESETS.map((preset) => preset.id)).toEqual(['full']);
    for (const preset of TA_PERMISSION_PRESETS) {
      expect(Object.keys(preset.permissions)).toEqual(TA_GRANTABLE_PERMISSION_KEYS);
    }
  });

  it('match the keys a TA map can store on the server', () => {
    const ta = require('../../src/utils/ta-permissions.js');
    expect(TA_GRANTABLE_PERMISSION_KEYS).toEqual(ta.TA_GRANTABLE_PERMISSION_KEYS);
  });
});

// A typo in can("...") or permission="..." would quietly hide a control from
// everyone, so every key the client names must be in the catalogue.
describe('keys named in client code', () => {
  const SRC = fileURLToPath(new URL('../../client/src', import.meta.url));
  const files = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(jsx?|mjs)$/.test(entry.name)) files.push(full);
    }
  };
  walk(SRC);

  const USE = /(?:\bcan\(|permission[:=]\s*\{?)\s*["']([A-Za-z]+)["']/g;
  const used = [];
  for (const file of files) {
    for (const match of readFileSync(file, 'utf8').matchAll(USE)) {
      used.push([relative(SRC, file), match[1]]);
    }
  }

  it('finds the checks it is meant to look at', () => {
    expect(used.length).toBeGreaterThan(25);
  });

  it.each(used)('%s names a catalogue key (%s)', (_file, key) => {
    expect(PERMISSION_KEYS).toContain(key);
  });
});
