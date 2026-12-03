// Make a page grantable to TAs for the length of one test, as adding 'ta' to
// its roles in shared/permission-catalog.json would. Returns a function that
// puts things back; call it in a finally block.
function grantTaPage(key) {
  const catalog = require('../../shared/permission-catalog.json');
  const perm = catalog.permissions.find((p) => p.key === key);
  if (!perm || perm.roles.includes('ta')) return () => {};
  perm.roles.push('ta');
  return () => {
    perm.roles.splice(perm.roles.indexOf('ta'), 1);
  };
}

module.exports = { grantTaPage };
