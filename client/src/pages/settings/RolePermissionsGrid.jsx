import {
  EDITABLE_ROLES,
  PERMISSION_GROUPS,
  isOpenToRole,
  permissionDescription,
  permissionLabel,
} from "../../lib/permissions";

// The course defaults for each role, one checkbox per key a role can be
// given. `grid` is { instructor: { key: bool }, staff: {...}, ta: {...} }.
// A person can still be set differently on the Users page.
export default function RolePermissionsGrid({ grid, onToggle }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[560px] text-sm">
        <caption className="sr-only">Course defaults for each role</caption>
        <thead>
          <tr className="border-b border-gray-200 text-left">
            <th scope="col" className="py-3 pr-4 font-semibold text-ink">
              Permission
            </th>
            {EDITABLE_ROLES.map((role) => (
              <th key={role.id} scope="col" className="w-28 px-2 py-3 text-center font-semibold text-ink">
                {role.label}
              </th>
            ))}
          </tr>
        </thead>
        {PERMISSION_GROUPS.map((group) => (
          <tbody key={group.id}>
            <tr>
              <th
                scope="colgroup"
                colSpan={EDITABLE_ROLES.length + 1}
                className="pt-5 pb-2 text-left text-xs font-semibold uppercase tracking-wide text-muted"
              >
                {group.label}
              </th>
            </tr>
            {group.keys.map((key) => (
              <tr key={key} className="border-b border-gray-100">
                <th scope="row" className="py-3 pr-4 text-left font-normal">
                  <span className="block font-medium text-ink">{permissionLabel(key)}</span>
                  <span className="block text-xs text-muted">{permissionDescription(key)}</span>
                </th>
                {EDITABLE_ROLES.map((role) => (
                  <td key={role.id} className="px-2 py-3 text-center">
                    {isOpenToRole(role.id, key) ? (
                      <input
                        type="checkbox"
                        checked={grid[role.id]?.[key] === true}
                        onChange={() => onToggle(role.id, key)}
                        aria-label={`${role.label}: ${permissionLabel(key)}`}
                        className="h-4 w-4 cursor-pointer accent-primary"
                      />
                    ) : (
                      <span className="text-muted" title={`${role.label} can't be given this`}>
                        <span aria-hidden="true">—</span>
                        <span className="sr-only">{`${role.label} can't be given this`}</span>
                      </span>
                    )}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        ))}
      </table>
    </div>
  );
}
