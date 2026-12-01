// Progress math and vocabulary shared by every long-running flow (issue #212):
// material uploads, LMS imports, and question / objective generation.
//
// Pure functions only — no React, no DOM — so the components and hooks that
// display progress stay thin and this logic is unit-testable under Node.

// Where one item of a batch (a file, a video) is in its life.
export const ITEM_STATUS = Object.freeze({
  QUEUED: "queued",
  UPLOADING: "uploading",
  PROCESSING: "processing",
  DONE: "done",
  FAILED: "failed",
});

const ACTIVE_STATUSES = new Set([ITEM_STATUS.UPLOADING, ITEM_STATUS.PROCESSING]);
const FINISHED_STATUSES = new Set([ITEM_STATUS.DONE, ITEM_STATUS.FAILED]);

export const isActiveStatus = (status) => ACTIVE_STATUSES.has(status);
export const isFinishedStatus = (status) => FINISHED_STATUSES.has(status);

// Whole-number percentage, clamped to 0–100. A total that is missing or zero
// reads as 0 rather than NaN or Infinity. Rounded down, so the bar never
// shows 100% (or a full bar) before the work is actually complete.
export function progressPercent(completed, total) {
  if (!Number.isFinite(total) || total <= 0) return 0;
  const ratio = Math.max(0, Math.min(1, (Number(completed) || 0) / total));
  return Math.floor(ratio * 100);
}

// How long a finished run stays on screen, settling, before its panel
// closes: long enough to see the calm confirmation, short enough not to
// hold anyone up.
export const COMPLETION_SETTLE_MS = 1200;

/**
 * Time left, extrapolated from the average pace so far.
 *
 * @returns {number|null} milliseconds, or null while there is nothing to go on
 *   yet (no work done, or no known total) — callers show "estimating" instead
 *   of a made-up number.
 */
export function estimateRemainingMs({ startedAt, now, completed, total }) {
  if (!startedAt || !Number.isFinite(total) || total <= 0) return null;
  if (!(completed > 0)) return null;
  if (completed >= total) return 0;
  const elapsed = Math.max(0, now - startedAt);
  return Math.round((elapsed / completed) * (total - completed));
}

// "0:07", "2:45", "1:02:03".
export function formatElapsed(ms) {
  const totalSeconds = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = String(totalSeconds % 60).padStart(2, "0");
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, "0")}:${seconds}`
    : `${minutes}:${seconds}`;
}

// Deliberately coarse: an estimate drawn from a handful of LLM calls is only
// good to the nearest few seconds or the nearest minute, and a precise-looking
// countdown that jumps around reads as broken.
export function formatRemaining(ms) {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return "Estimating time left…";
  if (ms <= 0) return "Almost done";
  const seconds = Math.ceil(ms / 1000);
  if (seconds < 60) return `About ${Math.max(5, Math.ceil(seconds / 5) * 5)} seconds left`;
  const minutes = Math.round(seconds / 60);
  return minutes <= 1 ? "About 1 minute left" : `About ${minutes} minutes left`;
}

/**
 * A batch's per-item state, as kept by useBatchProgress.
 *
 * @typedef {{ id: string, name: string, size?: number }} BatchItem
 * @typedef {{ status: string, message?: string, percent?: number,
 *             stageStartedAt?: number }} ItemState
 */

// Fresh state for a new batch: every item queued, in the order given.
export function startBatch(items) {
  return {
    order: items.map(({ id, name, size }) => ({ id, name, size })),
    states: Object.fromEntries(items.map((item) => [item.id, { status: ITEM_STATUS.QUEUED }])),
  };
}

// Merge one item's update. A change of status restarts that item's stage
// clock (so "uploading" and "processing" are timed separately) and drops a
// percentage that belonged to the previous stage.
export function applyItemUpdate(batch, id, update, now = Date.now()) {
  const previous = batch.states[id] || { status: ITEM_STATUS.QUEUED };
  const statusChanged = update.status && update.status !== previous.status;
  const next = statusChanged
    ? { status: update.status, stageStartedAt: now, ...stripUndefined(update) }
    : { ...previous, ...stripUndefined(update) };
  return { ...batch, states: { ...batch.states, [id]: next } };
}

function stripUndefined(object) {
  return Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined));
}

// Counts for a batch header: how many finished, failed and succeeded, and the
// 1-based position of the item being worked on ("2 of 5").
export function summarizeBatch(batch) {
  const total = batch.order.length;
  let finished = 0;
  let failed = 0;
  for (const { id } of batch.order) {
    const status = batch.states[id]?.status;
    if (isFinishedStatus(status)) finished += 1;
    if (status === ITEM_STATUS.FAILED) failed += 1;
  }
  return {
    total,
    finished,
    failed,
    succeeded: finished - failed,
    position: Math.min(finished + 1, total),
  };
}

/**
 * A calm, honest one-line confirmation for a finished batch.
 * describeBatchDone({ total: 3, failed: 0, succeeded: 3 }, "file", "uploaded")
 *   → "All 3 files uploaded"
 * With failures it says how many made it and that the rest need another try,
 * rather than leading with the failure.
 */
export function describeBatchDone({ total, failed, succeeded }, noun, verb) {
  const plural = (n) => `${n} ${noun}${n === 1 ? "" : "s"}`;
  if (total === 0) return "";
  if (failed === 0) return total === 1 ? `${plural(1)} ${verb}` : `All ${plural(total)} ${verb}`;
  const retry = failed === 1 ? "1 needs another try" : `${failed} need another try`;
  return `${succeeded} of ${plural(total)} ${verb} · ${retry}`;
}
