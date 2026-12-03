// What anyone may do in a course is decided per route by the course
// permission keys. The requireRole gates on the staff-tier mounts in
// server.js are only a first fence, so no route under them may rely on the
// fence alone: each one must name a check itself, in its middleware or in its
// handler (directly, or through a helper the handler calls).
//
// This reads the route and controller sources rather than loading them (the
// routers start the LLM services when required).

const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '../../src');
const read = (rel) => fs.readFileSync(path.join(SRC, rel), 'utf8');

// The routers mounted behind a staff-tier requireRole gate in server.js.
const GATED_ROUTERS = [
  'routes/question.js',
  'routes/canvas-quiz-import.js',
  'routes/rag-llm.js',
  'routes/material.js',
  'routes/objective.js',
  'routes/users.js',
];

// A check that decides access for one course, or a stated global gate.
const CHECK = /\b(assertCoursePermission|assertAnyCoursePermission|canInCourse|canAnyInCourse|courseRoleFor|coursePermissionsFor|requireCoursePermission|requireCourseMaterialsAccess|requireOwnedSection|requireRole)\b/;

// The source between a call's opening parenthesis and its match.
function callArgs(text, open) {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === '(') depth++;
    else if (text[i] === ')' && --depth === 0) return text.slice(open + 1, i);
  }
  return text.slice(open + 1);
}

// The body of a top-level function or const in a module's source.
function definition(source, name) {
  const start = source.search(new RegExp(`\\n(?:async\\s+)?(?:function\\s+${name}\\b|const\\s+${name}\\s*=)`));
  if (start === -1) return null;
  const rest = source.slice(start + 1);
  const end = rest.search(/\n(?:};?|\);)\n/);
  return end === -1 ? rest : rest.slice(0, end + 3);
}

// Whether a function, or anything it calls within its own module, checks.
function checks(source, name, seen = new Set()) {
  if (seen.has(name) || seen.size > 6) return false;
  seen.add(name);
  const body = definition(source, name);
  if (!body) return false;
  if (CHECK.test(body)) return true;
  const called = new Set([...body.matchAll(/\b([A-Za-z_]\w*)\s*\(/g)].map((m) => m[1]));
  return [...called].some((callee) => checks(source, callee, seen));
}

function routesOf(routerFile) {
  const source = read(routerFile);
  // Controllers and other modules the router requires, by local name.
  const modules = {};
  for (const m of source.matchAll(/const\s+(\w+)\s*=\s*require\(['"](\.\.\/[^'"]+)['"]\)/g)) {
    modules[m[1]] = path.join(path.dirname(routerFile), m[2]);
  }
  // Functions taken from a module by name: const { a, b } = require('../x').
  const imported = {};
  for (const m of source.matchAll(/const\s*\{([^}]+)\}\s*=\s*require\(['"](\.\.\/[^'"]+)['"]\)/g)) {
    for (const name of m[1].split(',').map((n) => n.trim().split(/\s*:\s*/).pop()).filter(Boolean)) {
      imported[name] = path.join(path.dirname(routerFile), m[2]);
    }
  }
  const routes = [];
  const call = /router\.(get|post|put|delete|patch)\(/g;
  let match;
  while ((match = call.exec(source))) {
    const args = callArgs(source, match.index + match[0].length - 1);
    const routePath = (args.match(/^\s*["']([^"']+)["']/) || [])[1];
    routes.push({ verb: match[1].toUpperCase(), routePath, args, modules, imported });
  }
  return routes;
}

const sourceOf = (file) => read(fs.existsSync(path.join(SRC, `${file}.js`)) ? `${file}.js` : file);

function routeChecks({ args, modules, imported = {} }) {
  if (CHECK.test(args)) return true;
  for (const ref of args.matchAll(/\b(\w+)\.(\w+)\b/g)) {
    const file = modules[ref[1]];
    if (file && checks(sourceOf(file), ref[2])) return true;
  }
  for (const ref of args.matchAll(/\b(\w+)\b/g)) {
    const file = imported[ref[1]];
    if (file && checks(sourceOf(file), ref[1])) return true;
  }
  return false;
}

const cases = GATED_ROUTERS.flatMap((file) =>
  routesOf(file).map((route) => [`${file} ${route.verb} ${route.routePath}`, route])
);

describe('routes behind a staff-tier gate', () => {
  it('are all found', () => {
    expect(cases.length).toBeGreaterThan(40);
    for (const [, route] of cases) expect(route.routePath).toBeTruthy();
  });

  it.each(cases)('%s checks access itself', (_name, route) => {
    expect(routeChecks(route)).toBe(true);
  });

  it('would notice a route with no check', () => {
    const route = { args: "'/x', express.json(), someController.plainHandler", modules: {} };
    expect(routeChecks(route)).toBe(false);
  });
});

describe('server.js', () => {
  const server = read('server.js');

  it('gates each staff-tier router this test reads', () => {
    for (const [mount, file] of [
      ['/api/question', 'questionRoutes'],
      ['/api/question-import/canvas', 'canvasQuizImportRoutes'],
      ['/api/rag-llm', 'ragLlmRoutes'],
      ['/api/material', 'materialRoutes'],
      ['/api/objective', 'objectiveRoutes'],
      ['/api/users', 'userRoutes'],
    ]) {
      expect(server).toContain(`app.use("${mount}", ensureAuthenticatedAPI, requireRole(ROLES.STAFF), ${file});`);
    }
  });

  it('leaves analytics to the analytics key', () => {
    expect(server).toContain('app.use("/api/analytics", ensureAuthenticatedAPI, analyticsRoutes);');
  });
});
