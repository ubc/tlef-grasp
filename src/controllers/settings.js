const settingsService = require('../services/settings');
const { hasStaffAccessInCourse } = require('../utils/course-access');
const { assertCoursePermission, canInCourse, sanitizePermissionDefaults } = require('../utils/course-permissions');

/**
 * Get application settings handler
 */
const getSettingsHandler = async (req, res) => {
    try {
        const { courseId } = req.params;
        if (!courseId) {
            return res.status(400).json({ success: false, error: 'Course ID is required' });
        }
        if (!(await hasStaffAccessInCourse(req.user, courseId))) {
            return res.status(403).json({ success: false, error: 'Staff access is not granted in this course' });
        }
        const settings = await settingsService.getSettings(courseId);
        res.json({
            success: true,
            settings
        });
    } catch (error) {
        console.error('Error in getSettingsHandler:', error);
        res.status(500).json({
            success: false,
            error: 'Failed to fetch settings'
        });
    }
};

/**
 * Update application settings handler
 */
const updateSettingsHandler = async (req, res) => {
    try {
        const { courseId } = req.params;
        if (!courseId) {
            return res.status(400).json({ success: false, error: 'Course ID is required' });
        }
        // TAs never hold 'settings' (the catalogue does not open it to them):
        // this is where their own permissions are managed.
        if (!(await assertCoursePermission(req, res, courseId, 'settings'))) return;
        const updateData = { ...req.body };
        // Replaced by permissionDefaults; nobody writes the old map any more.
        delete updateData.coInstructorPermissions;
        // Some fields need a permission of their own, held only by the owner
        // and app administrators: the permission defaults (so someone with
        // Settings access cannot widen their own role) and the generation
        // controls (they change what everyone's generation costs and whether
        // flagged questions are repaired). Other settings (prompts, bloom) are
        // still saved.
        const FIELD_PERMISSIONS = {
            permissionDefaults: 'managePermissions',
            reasoningEffort: 'editGenerationSettings',
            autoFixEnabled: 'editGenerationSettings',
        };
        for (const [field, key] of Object.entries(FIELD_PERMISSIONS)) {
            if (field in updateData && !(await canInCourse(req, courseId, key))) {
                delete updateData[field];
            }
        }
        if ('permissionDefaults' in updateData) {
            const defaults = sanitizePermissionDefaults(updateData.permissionDefaults);
            if (!defaults) {
                return res.status(400).json({
                    success: false,
                    error: 'permissionDefaults must map instructor, staff and ta to true/false for keys that role can hold',
                });
            }
            updateData.permissionDefaults = defaults;
        }
        const result = await settingsService.updateSettings(courseId, updateData);
        res.json({
            success: true,
            settings: result
        });
    } catch (error) {
        console.error('Error in updateSettingsHandler:', error);
        res.status(500).json({
            success: false,
            error: 'Failed to update settings'
        });
    }
};

/**
 * Get default application settings (prompts)
 */
const getDefaultSettingsHandler = async (req, res) => {
    try {
        const { DEFAULT_PROMPTS } = require('../constants/app-constants');
        res.json({
            success: true,
            defaults: {
                prompts: DEFAULT_PROMPTS
            }
        });
    } catch (error) {
        console.error('Error in getDefaultSettingsHandler:', error);
        res.status(500).json({
            success: false,
            error: 'Failed to fetch default settings'
        });
    }
};

module.exports = {
    getSettingsHandler,
    updateSettingsHandler,
    getDefaultSettingsHandler
};
