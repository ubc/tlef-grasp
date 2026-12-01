// Progress display shared by every long-running flow (issue #212).
//
//   ProgressBar     the bar itself: determinate (value/max) or indeterminate
//   RunProgress     a whole run: bar, "X of N", elapsed / time left
//   ItemStatusIcon  one item's status as an icon (queued, working, done, failed)
//   ItemProgress    one item's own bar, for its current stage
//
// These only display. What counts as progress, and the time estimates, live in
// lib/progress.js; per-item state lives in hooks/useBatchProgress.js.

import { useNow, useStartedAt } from "../../hooks/useNow";
import {
  ITEM_STATUS,
  estimateRemainingMs,
  formatElapsed,
  formatRemaining,
  progressPercent,
} from "../../lib/progress";

/**
 * @param {{ label: string, value?: number, max?: number, indeterminate?: boolean,
 *           valueText?: string, size?: "sm" | "md", className?: string }} props
 *   `label` names the bar for assistive tech; it is not shown.
 */
export function ProgressBar({
  label,
  value = 0,
  max = 100,
  indeterminate = false,
  valueText,
  size = "md",
  className = "",
}) {
  const percent = progressPercent(value, max);
  const height = size === "sm" ? "h-1.5" : "h-2.5";

  return (
    // Spans, not divs: bars also sit inside list rows wrapped in <label>,
    // which may only hold phrasing content.
    <span
      role="progressbar"
      aria-label={label}
      aria-valuemin={indeterminate ? undefined : 0}
      aria-valuemax={indeterminate ? undefined : 100}
      aria-valuenow={indeterminate ? undefined : percent}
      aria-valuetext={valueText}
      aria-busy={indeterminate || undefined}
      className={`relative block w-full overflow-hidden rounded-full bg-gray-200 ${height} ${className}`}
    >
      {indeterminate ? (
        <span className="absolute inset-y-0 left-0 block w-2/5 rounded-full bg-primary motion-safe:animate-progress-indeterminate" />
      ) : (
        <span
          className="block h-full rounded-full bg-primary transition-[width] duration-500 ease-out motion-reduce:transition-none"
          style={{ width: `${percent}%` }}
        />
      )}
    </span>
  );
}

/**
 * Progress of a whole run.
 *
 * With a `total`, shows "completed of total" and an estimate of the time left
 * from the pace so far. Without one (a single long AI call), the bar is
 * indeterminate and the elapsed time is shown instead — no invented estimate.
 *
 * @param {{ active: boolean, label: string, completed?: number, total?: number,
 *           unit?: string, hint?: string, tone?: "neutral" | "info",
 *           className?: string }} props
 *   `unit` is the plural noun for the count ("files", "questions").
 */
export function RunProgress({
  active,
  label,
  completed = 0,
  total,
  unit = "",
  hint,
  tone = "neutral",
  className = "",
}) {
  const startedAt = useStartedAt(active);
  const now = useNow(active);
  const counted = Number.isFinite(total) && total > 0;
  const shown = counted ? Math.min(completed, total) : 0;
  const elapsed = startedAt ? now - startedAt : 0;

  const timing = counted
    ? formatRemaining(estimateRemainingMs({ startedAt, now, completed: shown, total }))
    : `Elapsed ${formatElapsed(elapsed)}`;
  const countText = counted ? `${shown} of ${total}${unit ? ` ${unit}` : ""}` : "";

  const frame =
    tone === "info" ? "border-sky-200 bg-sky-50" : "border-gray-200 bg-white";

  return (
    <div className={`rounded-xl border p-4 ${frame} ${className}`}>
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        {/* Only the label and count are live: re-announcing a ticking clock
            every second would drown out everything else. */}
        <p role="status" aria-live="polite" className="text-sm font-medium text-ink">
          {label}
          {countText && <span className="font-normal text-muted"> — {countText}</span>}
        </p>
        {active && <span className="text-xs text-muted tabular-nums">{timing}</span>}
      </div>
      <ProgressBar
        label={label}
        value={shown}
        max={counted ? total : 100}
        indeterminate={active && !counted}
        valueText={countText || undefined}
      />
      {hint && <p className="mt-2 text-xs text-muted">{hint}</p>}
    </div>
  );
}

const STATUS_ICONS = {
  [ITEM_STATUS.QUEUED]: "fa-clock text-gray-400",
  [ITEM_STATUS.UPLOADING]: "fa-spinner fa-spin text-primary",
  [ITEM_STATUS.PROCESSING]: "fa-spinner fa-spin text-primary",
  [ITEM_STATUS.DONE]: "fa-check-circle text-green-600",
  [ITEM_STATUS.FAILED]: "fa-exclamation-circle text-danger",
};

const DEFAULT_STATUS_LABELS = {
  [ITEM_STATUS.QUEUED]: "Waiting",
  [ITEM_STATUS.UPLOADING]: "Uploading",
  [ITEM_STATUS.PROCESSING]: "Processing",
  [ITEM_STATUS.DONE]: "Done",
  [ITEM_STATUS.FAILED]: "Failed",
};

// `labels` overrides the spoken status per flow, e.g. { processing: "Importing" }.
export function ItemStatusIcon({ status, labels, className = "" }) {
  if (!status) return null;
  const label = { ...DEFAULT_STATUS_LABELS, ...labels }[status] || status;
  return (
    <i
      className={`fas ${STATUS_ICONS[status] || ""} shrink-0 ${className}`}
      role="img"
      aria-label={label}
    />
  );
}

/**
 * One item's own progress for the stage it is in:
 *  - uploading: bar by percent sent, with time left from the transfer rate
 *  - processing: indeterminate bar with how long it has been at it, since the
 *    server does not report how far through a file it is
 * Renders nothing for queued, done or failed items.
 *
 * @param {{ name: string, state?: { status: string, percent?: number,
 *           stageStartedAt?: number }, processingText?: string }} props
 */
export function ItemProgress({ name, state, processingText = "Processing" }) {
  const status = state?.status;
  const working = status === ITEM_STATUS.UPLOADING || status === ITEM_STATUS.PROCESSING;
  const now = useNow(working);
  if (!working) return null;

  const startedAt = state.stageStartedAt;
  if (status === ITEM_STATUS.UPLOADING) {
    const percent = state.percent || 0;
    const remaining = estimateRemainingMs({ startedAt, now, completed: percent, total: 100 });
    return (
      <span className="mt-1.5 block">
        <ProgressBar
          size="sm"
          label={`Uploading ${name}`}
          value={percent}
          valueText={`${percent}% uploaded`}
        />
        <span className="mt-1 block text-xs text-muted tabular-nums">
          Uploading {percent}% · {formatRemaining(remaining)}
        </span>
      </span>
    );
  }

  return (
    <span className="mt-1.5 block">
      <ProgressBar size="sm" label={`${processingText} ${name}`} indeterminate />
      <span className="mt-1 block text-xs text-muted tabular-nums">
        {processingText}… {startedAt ? formatElapsed(now - startedAt) : ""}
      </span>
    </span>
  );
}
