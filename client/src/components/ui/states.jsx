// Loading / empty placeholders shared across pages. Loading uses the same
// calm, slowly turning ring as every other wait in the app.

import { CalmSpinner } from "./progress";

export function LoadingState({ label = "Loading...", className = "" }) {
  return (
    <div role="status" className={`py-16 text-center text-muted ${className}`}>
      <CalmSpinner size="lg" className="mb-3" />
      <p>{label}</p>
    </div>
  );
}

export function LoadingRow({ label = "Loading..." }) {
  return (
    <div role="status" className="flex items-center justify-center gap-3 py-10 text-muted">
      <CalmSpinner size="md" />
      <span>{label}</span>
    </div>
  );
}

// White card with a large icon, used when a list has nothing to show.
export function EmptyState({ icon = "fa-inbox", title, message, children }) {
  return (
    <div className="rounded-2xl bg-white py-16 text-center shadow-sm">
      <i className={`fas ${icon} mb-4 text-4xl text-gray-300`} />
      {title && <h3 className="text-lg font-semibold text-ink">{title}</h3>}
      {message && <p className="mt-1 text-muted">{message}</p>}
      {children}
    </div>
  );
}
