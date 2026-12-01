// Progress display shared by every long-running flow (issue #212).
//
//   ProgressBar     a bar for measured progress (value of max)
//   CalmSpinner     a slowly turning, softly fading ring, for work whose
//                   length cannot be measured
//   RunProgress     a whole run: bar or ring, "X of N", elapsed / time left,
//                   and a calm confirmation once it has finished
//   ItemStatusIcon  one item's status as an icon (queued, working, done, failed)
//   ItemProgress    one item's own readout, for its current stage
//
// Designed to make waiting restful rather than urgent: a soft teal-on-sand
// palette (the calm-* tokens in index.css), slow eased motion, a bar that
// only ever moves with real progress, and a quiet glow rather than a burst on
// completion. All motion is motion-safe only.
//
// These only display. What counts as progress, and the time estimates, live in
// lib/progress.js; per-item state lives in hooks/useBatchProgress.js.

import { useNow, useStartedAt } from "../../hooks/useNow";
import {
  ITEM_STATUS,
  isActiveStatus,
  estimateRemainingMs,
  formatElapsed,
  formatRemaining,
  progressPercent,
} from "../../lib/progress";

/**
 * @param {{ label: string, value?: number, max?: number,
 *           valueText?: string, size?: "sm" | "md", className?: string }} props
 *   `label` names the bar for assistive tech; it is not shown.
 */
export function ProgressBar({
  label,
  value = 0,
  max = 100,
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
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent}
      aria-valuetext={valueText}
      className={`relative block w-full overflow-hidden rounded-full bg-calm-track ${height} ${className}`}
    >
      {/* A slow ease-in-out glide between real values, never a jump. */}
      <span
        className="block h-full rounded-full bg-calm-fill transition-[width] duration-700 ease-in-out motion-reduce:transition-none"
        style={{ width: `${percent}%` }}
      />
    </span>
  );
}

const SPINNER_SIZES = { sm: "h-4 w-4", md: "h-6 w-6", lg: "h-8 w-8", xl: "h-12 w-12" };

/**
 * A ring that turns slowly while softly fading in and out — the one "still
 * working" signal used across the app, wherever progress cannot be measured
 * (and beside a bar while a measured run is active). With reduced motion it
 * rests as a still, partly drawn ring.
 *
 * @param {{ label?: string, size?: "sm" | "md" | "lg" | "xl",
 *           tone?: "calm" | "current", className?: string }} props
 *   - `label`: announced as an (indeterminate) progress bar; without one it
 *     is decorative, for when nearby text already says what is happening.
 *   - `tone`: "calm" is the teal-on-sand palette; "current" follows the text
 *     colour, for use inside coloured buttons.
 */
export function CalmSpinner({ label, size = "md", tone = "calm", className = "" }) {
  const a11y = label
    ? { role: "progressbar", "aria-label": label, "aria-busy": true }
    : { "aria-hidden": true };
  const track = tone === "current" ? "stroke-current opacity-25" : "stroke-calm-track";
  const arc = tone === "current" ? "stroke-current" : "stroke-calm-fill";
  return (
    <span
      {...a11y}
      className={`inline-block shrink-0 align-middle ${SPINNER_SIZES[size] || SPINNER_SIZES.md} ${className}`}
    >
      <svg
        viewBox="0 0 24 24"
        fill="none"
        className="h-full w-full opacity-80 motion-safe:animate-progress-orbit"
      >
        <circle cx="12" cy="12" r="9" strokeWidth="2.5" className={track} />
        {/* A third of the ring, with rounded ends. */}
        <circle
          cx="12"
          cy="12"
          r="9"
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeDasharray="19 38"
          className={arc}
        />
      </svg>
    </span>
  );
}

/**
 * Progress of a whole run.
 *
 * With a `total`, shows "completed of total" and an estimate of the time left
 * from the pace so far. Without one (a single long AI call) there is nothing
 * honest to fill a bar with, so only the calm ring turns beside the label and
 * the elapsed time is shown instead — no invented estimate. The ring also
 * turns beside a measured run's label while it is active.
 *
 * Once `finished`, it settles: a check, `doneLabel` as a calm confirmation,
 * and a single soft glow. With `needsAttention` (some items failed) the check
 * becomes a warm amber notice instead, so the confirmation stays honest.
 *
 * @param {{ active: boolean, label: string, completed?: number, total?: number,
 *           unit?: string, hint?: string, finished?: boolean,
 *           doneLabel?: string, needsAttention?: boolean,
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
  finished = false,
  doneLabel = "All done",
  needsAttention = false,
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

  const settled = finished && !active;
  const unmeasured = active && !counted;

  return (
    <div
      className={`rounded-xl border border-calm-border bg-calm-surface p-4 ${
        settled ? "motion-safe:animate-progress-settle" : ""
      } ${className}`}
    >
      <div
        className={`flex flex-wrap justify-between gap-x-4 gap-y-1 ${
          active ? "items-center" : "items-baseline"
        } ${unmeasured ? "" : "mb-2"}`}
      >
        {/* Only the label and count are live: re-announcing a ticking clock
            every second would drown out everything else. */}
        <p
          role="status"
          aria-live="polite"
          className="flex items-center gap-3 text-sm font-medium text-ink"
        >
          {/* The ring turns whenever the run is active, so there is always
              visible life between updates (question batches can be tens of
              seconds apart). When a bar measures the run, the bar is the
              progressbar and the ring is decorative. */}
          {active && <CalmSpinner label={unmeasured ? label : undefined} />}
          <span>
            {settled ? (
              <>
                <i
                  className={`fas mr-2 ${
                    needsAttention ? "fa-circle-info text-warning" : "fa-circle-check text-calm-done"
                  }`}
                  aria-hidden="true"
                />
                {doneLabel}
              </>
            ) : (
              <>
                {label}
                {countText && <span className="font-normal text-muted"> — {countText}</span>}
              </>
            )}
          </span>
        </p>
        {active && <span className="text-xs text-muted tabular-nums">{timing}</span>}
      </div>
      {!unmeasured && (
        <ProgressBar
          label={settled ? doneLabel : label}
          value={shown}
          max={counted ? total : 100}
          valueText={countText || undefined}
        />
      )}
      {hint && !settled && <p className="mt-2 text-xs text-muted">{hint}</p>}
    </div>
  );
}

// Finished states as icons. A problem is shown in warm amber with its reason
// beside it: clearly flagged, but not alarming.
const STATUS_ICONS = {
  [ITEM_STATUS.DONE]: "fa-circle-check text-calm-done",
  [ITEM_STATUS.FAILED]: "fa-circle-exclamation text-warning",
};

const DEFAULT_STATUS_LABELS = {
  [ITEM_STATUS.QUEUED]: "Waiting",
  [ITEM_STATUS.UPLOADING]: "Uploading",
  [ITEM_STATUS.PROCESSING]: "Processing",
  [ITEM_STATUS.DONE]: "Done",
  [ITEM_STATUS.FAILED]: "Failed",
};

// `labels` overrides the spoken status per flow, e.g. { processing: "Importing" }.
// Waiting is a hollow ring; working is the calm, slowly turning ring.
export function ItemStatusIcon({ status, labels, className = "" }) {
  if (!status) return null;
  const label = { ...DEFAULT_STATUS_LABELS, ...labels }[status] || status;

  if (isActiveStatus(status)) {
    return (
      <span role="img" aria-label={label} className={`inline-flex shrink-0 ${className}`}>
        <CalmSpinner size="sm" />
      </span>
    );
  }

  if (status === ITEM_STATUS.QUEUED) {
    return (
      <span
        role="img"
        aria-label={label}
        className={`inline-flex h-4 w-4 shrink-0 items-center justify-center ${className}`}
      >
        <span className="block h-2.5 w-2.5 rounded-full border-2 border-calm-border" />
      </span>
    );
  }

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
 *  - processing: how long it has been at it (its status icon is the turning
 *    ring), since the server does not report how far through a file it is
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
    <span className="mt-1 block text-xs text-muted tabular-nums">
      {processingText}… {startedAt ? formatElapsed(now - startedAt) : ""}
    </span>
  );
}
