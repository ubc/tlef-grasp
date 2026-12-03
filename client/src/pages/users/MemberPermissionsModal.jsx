import { useEffect, useState } from "react";
import Modal from "../../components/ui/Modal";
import {
  EDITABLE_ROLES,
  PERMISSION_GROUPS,
  editableKeys,
  permissionDescription,
  permissionLabel,
} from "../../lib/permissions";

const DEFAULT = "default";
const ALLOW = "allow";
const DENY = "deny";

const choiceFromOverride = (value) =>
  value === true ? ALLOW : value === false ? DENY : DEFAULT;

// One person's own permissions in this course. Each key either follows the
// course default for their role (set in Settings → Role Permissions) or is
// allowed or denied for them alone. Saving sends only the keys set for them,
// via PUT /api/users/course/:courseId/permissions.
//
// `member` is a Users page row: { userId, displayName, permissionRole,
// permissionOverrides, defaultPermissions }.
export default function MemberPermissionsModal({ open, member, onClose, onSave, saving }) {
  const role = member?.permissionRole;
  const keys = role ? editableKeys(role) : [];
  const [choices, setChoices] = useState({});

  useEffect(() => {
    if (!open || !role) return;
    const overrides = member.permissionOverrides || {};
    setChoices(Object.fromEntries(editableKeys(role).map((key) => [key, choiceFromOverride(overrides[key])])));
  }, [open, role, member]);

  const roleLabel = EDITABLE_ROLES.find((r) => r.id === role)?.label || "this role";
  const defaults = member?.defaultPermissions || {};
  const allDefault = keys.every((key) => (choices[key] || DEFAULT) === DEFAULT);

  const save = () => {
    const overrides = {};
    for (const key of keys) {
      if (choices[key] === ALLOW) overrides[key] = true;
      if (choices[key] === DENY) overrides[key] = false;
    }
    onSave(overrides);
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`Permissions — ${member?.displayName || "this person"}`}
      wide
      footer={
        <>
          <button
            type="button"
            onClick={() => setChoices(Object.fromEntries(keys.map((key) => [key, DEFAULT])))}
            disabled={allDefault}
            className="mr-auto rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-ink transition-colors hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50"
          >
            Use course defaults
          </button>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-ink transition-colors hover:bg-gray-50"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={save}
            className="rounded-lg bg-primary px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-primary/85 disabled:opacity-50"
          >
            {saving ? "Saving..." : "Save Permissions"}
          </button>
        </>
      }
    >
      <p className="mb-4 text-sm text-muted">
        Each permission follows the course default for {roleLabel.toLowerCase()} unless
        you allow or deny it for this person. Course defaults are set in Settings →
        Role Permissions. Changes apply on their next page load.
      </p>

      {PERMISSION_GROUPS.map((group) => {
        const groupKeys = group.keys.filter((key) => keys.includes(key));
        if (groupKeys.length === 0) return null;
        return (
          <section key={group.id} className="mb-5">
            <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted">
              {group.label}
            </h3>
            <ul className="divide-y divide-gray-100 rounded-lg border border-gray-200">
              {groupKeys.map((key) => {
                const selectId = `member-perm-${key}`;
                return (
                  <li key={key} className="flex flex-wrap items-center justify-between gap-3 p-3">
                    <label htmlFor={selectId} className="min-w-0 flex-1">
                      <span className="block text-sm font-medium text-ink">{permissionLabel(key)}</span>
                      <span className="block text-xs text-muted">{permissionDescription(key)}</span>
                    </label>
                    <select
                      id={selectId}
                      value={choices[key] || DEFAULT}
                      onChange={(event) =>
                        setChoices((prev) => ({ ...prev, [key]: event.target.value }))
                      }
                      className="rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-sm text-ink"
                    >
                      <option value={DEFAULT}>
                        Course default ({defaults[key] ? "allowed" : "denied"})
                      </option>
                      <option value={ALLOW}>Allow</option>
                      <option value={DENY}>Deny</option>
                    </select>
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
    </Modal>
  );
}
