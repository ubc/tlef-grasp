jest.mock('../../src/utils/course-permissions', () =>
  require('../fixtures/course-permissions-mock').create());
const coursePermissions = require('../fixtures/course-permissions-mock');
const express = require('express');
const request = require('supertest');

jest.mock('../../src/utils/auth', () => ({
  isAppAdministrator: jest.fn(),
}));

jest.mock('../../src/services/course-section', () => ({
  getCourseSections: jest.fn(),
  getSectionsOwnedByUser: jest.fn(),
}));

jest.mock('../../src/services/lms-section-link', () => ({
  removeSectionLmsLink: jest.fn(),
  confirmSectionLmsLink: jest.fn(),
  getSectionLmsLink: jest.fn(),
}));

const { isAppAdministrator } = require('../../src/utils/auth');
const { getSectionsOwnedByUser } = require('../../src/services/course-section');
const lmsSectionLinkService = require('../../src/services/lms-section-link');
const lmsRoutes = require('../../src/routes/lms');

function buildApp() {
  const app = express();
  app.use((req, _res, next) => {
    req.user = { _id: '507f1f77bcf86cd799439011' };
    next();
  });
  app.use('/api/lms', lmsRoutes);
  return app;
}

describe('Provider-neutral LMS routes', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    coursePermissions.setRole('instructor');
    isAppAdministrator.mockResolvedValue(false);
    getSectionsOwnedByUser.mockResolvedValue([{ sectionId: '101' }]);
    lmsSectionLinkService.removeSectionLmsLink.mockResolvedValue(true);
  });

  it('removes a section link without requiring either provider connection', async () => {
    const response = await request(buildApp())
      .delete('/api/lms/courses/local-1/sections/101/link');

    expect(response.status).toBe(204);
    expect(lmsSectionLinkService.removeSectionLmsLink).toHaveBeenCalledWith(
      'local-1',
      '101'
    );
  });

  it('does not let an instructor remove another owner’s section link', async () => {
    getSectionsOwnedByUser.mockResolvedValue([]);

    const response = await request(buildApp())
      .delete('/api/lms/courses/local-1/sections/101/link');

    expect(response.status).toBe(403);
    expect(lmsSectionLinkService.removeSectionLmsLink).not.toHaveBeenCalled();
  });

  describe('POST .../link/confirm (issue #187)', () => {
    const CONFIRM_URL = '/api/lms/courses/local-1/sections/101/link/confirm';

    it('lets the section\u2019s new owner keep its link', async () => {
      lmsSectionLinkService.confirmSectionLmsLink.mockResolvedValue(true);
      lmsSectionLinkService.getSectionLmsLink.mockResolvedValue({
        provider: 'canvas',
        ownerConfirmationPending: false,
      });

      const response = await request(buildApp()).post(CONFIRM_URL);

      expect(response.status).toBe(200);
      expect(response.body.link.ownerConfirmationPending).toBe(false);
      expect(lmsSectionLinkService.confirmSectionLmsLink).toHaveBeenCalledWith('local-1', '101');
    });

    it('404s a section with no link', async () => {
      lmsSectionLinkService.confirmSectionLmsLink.mockResolvedValue(false);

      const response = await request(buildApp()).post(CONFIRM_URL);

      expect(response.status).toBe(404);
    });

    it('does not let anyone but the section\u2019s owner confirm it', async () => {
      getSectionsOwnedByUser.mockResolvedValue([]);

      const response = await request(buildApp()).post(CONFIRM_URL);

      expect(response.status).toBe(403);
      expect(lmsSectionLinkService.confirmSectionLmsLink).not.toHaveBeenCalled();
    });
  });
});
