// Make a page grantable to TAs for the length of one test, as adding 'ta' to
// its roles in shared/permission-catalog.json would. Returns a function that
// puts things back; call it in a finally block.
function grantTaPage(key) {
  const catalog = require('../../shared/permission-catalog.json');
  const { TA_GRANTABLE_PERMISSION_KEYS } = require('../../src/utils/ta-permissions');
  const perm = catalog.permissions.find((p) => p.key === key);
  if (!perm || perm.roles.includes('ta')) return () => {};
  perm.roles.push('ta');
  TA_GRANTABLE_PERMISSION_KEYS.push(key);
  return () => {
    perm.roles.splice(perm.roles.indexOf('ta'), 1);
    const index = TA_GRANTABLE_PERMISSION_KEYS.indexOf(key);
    if (index !== -1) TA_GRANTABLE_PERMISSION_KEYS.splice(index, 1);
  };
}

module.exports = { grantTaPage };
