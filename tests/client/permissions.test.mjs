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
  EDITABLE_ROLES,
  PERMISSION_GROUPS,
  isOpenToRole,
  permissionChecker,
  firstAllowedPath,
  permissionLabel,
  permissionDescription,
  editableKeys,
  catalogDefault,
  roleDefaultsGrid,
  catalogDefaultsGrid,
  toPermissionDefaults,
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

  it('names a catalogue key for every page', () => {
    for (const { key } of PAGE_PERMISSIONS) {
      expect(PERMISSION_KEYS).toContain(key);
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

describe('permission editors', () => {
  const ROLE_IDS = EDITABLE_ROLES.map((role) => role.id);

  it('edit the roles the server lets be edited', () => {
    expect(ROLE_IDS).toEqual(server.EDITABLE_ROLES);
  });

  it('list every key some role can be given, once, with a label and description', () => {
    const listed = PERMISSION_GROUPS.flatMap((group) => group.keys);
    expect(new Set(listed).size).toBe(listed.length);
    const givable = PERMISSION_KEYS.filter((key) => ROLE_IDS.some((role) => isOpenToRole(role, key)));
    expect([...listed].sort()).toEqual([...givable].sort());
    for (const key of listed) {
      expect(permissionLabel(key)).not.toBe(key);
      expect(permissionDescription(key)).not.toBe('');
    }
  });

  it('offer each role only the keys it can hold', () => {
    expect(editableKeys('ta')).toEqual(['dashboard', 'courseMaterials', 'questionGeneration', 'questionBank']);
    expect(editableKeys('staff')).not.toContain('approveQuestions');
    expect(editableKeys('instructor')).toContain('approveQuestions');
    expect(editableKeys('instructor')).not.toContain('managePermissions');
  });

  it('agree with the server on catalogue defaults', () => {
    for (const role of ROLE_IDS) {
      for (const key of PERMISSION_KEYS) {
        const serverDefault = server.resolvePermission(role, key, []);
        expect([role, key, catalogDefault(role, key)]).toEqual([role, key, serverDefault]);
      }
    }
  });

  it('show saved defaults, falling back to the old co-instructor map', () => {
    const grid = roleDefaultsGrid({ coInstructorPermissions: { questionBank: false, approveQuestions: false } });
    expect(grid.instructor.questionBank).toBe(false);
    expect(grid.instructor.approveQuestions).toBe(false);
    expect(grid.staff.questionBank).toBe(false);
    // Staff can never approve, so the old map's key is not offered.
    expect(grid.staff).not.toHaveProperty('approveQuestions');
    expect(grid.ta.questionBank).toBe(true);

    const saved = roleDefaultsGrid({
      coInstructorPermissions: { questionBank: false },
      permissionDefaults: { instructor: {}, staff: {}, ta: { courseMaterials: false } },
    });
    expect(saved.instructor.questionBank).toBe(true);
    expect(saved.ta.courseMaterials).toBe(false);
  });

  it('save only what differs from the catalogue, for every role', () => {
    expect(toPermissionDefaults(catalogDefaultsGrid())).toEqual({ instructor: {}, staff: {}, ta: {} });
    const grid = catalogDefaultsGrid();
    grid.ta.questionBank = false;
    grid.staff.quizScores = false;
    const saved = toPermissionDefaults(grid);
    expect(saved).toEqual({ instructor: {}, staff: { quizScores: false }, ta: { questionBank: false } });
    // What the server would accept.
    expect(server.sanitizePermissionDefaults(saved)).toEqual(saved);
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
