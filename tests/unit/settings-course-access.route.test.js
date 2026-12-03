jest.mock('../../src/utils/course-permissions', () =>
  require('../fixtures/course-permissions-mock').create());
const coursePermissions = require('../fixtures/course-permissions-mock');
const express = require('express');
const request = require('supertest');

jest.mock('../../src/services/settings', () => ({
  getSettings: jest.fn(),
  updateSettings: jest.fn(),
}));


const settingsService = require('../../src/services/settings');
const settingsController = require('../../src/controllers/settings');

function buildApp(user = { _id: 'ta-1' }) {
  const app = express();
  app.use((req, _res, next) => {
    req.user = user;
    next();
  });
  app.get('/courses/:courseId/settings', settingsController.getSettingsHandler);
  return app;
}

// Course settings (prompts, permission defaults) are read by whoever holds
// the settings key, the same key that opens the Settings page.
describe('GET /courses/:courseId/settings course-scoped access', () => {
  afterEach(() => {
    jest.clearAllMocks();
  });

  it('lets an instructor read settings', async () => {
    coursePermissions.setRole('instructor');
    settingsService.getSettings.mockResolvedValue({ prompts: {} });

    const response = await request(buildApp()).get('/courses/course-1/settings');

    expect(response.status).toBe(200);
    expect(response.body.success).toBe(true);
    expect(coursePermissions.checks()).toEqual([{ courseId: 'course-1', key: 'settings' }]);
  });

  it('refuses a TA, who can never open Settings', async () => {
    coursePermissions.setRole('ta');

    const response = await request(buildApp()).get('/courses/course-1/settings');

    expect(response.status).toBe(403);
    expect(settingsService.getSettings).not.toHaveBeenCalled();
  });

  it('refuses a co-instructor whose settings key is off', async () => {
    coursePermissions.setRole('instructor', { settings: false });

    const response = await request(buildApp()).get('/courses/course-1/settings');

    expect(response.status).toBe(403);
  });

  it('refuses someone with no role in the course', async () => {
    coursePermissions.setRole(null);

    const response = await request(buildApp()).get('/courses/course-2/settings');

    expect(response.status).toBe(403);
    expect(settingsService.getSettings).not.toHaveBeenCalled();
  });
});
