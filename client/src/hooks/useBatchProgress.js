import { useCallback, useMemo, useState } from "react";
import { applyItemUpdate, startBatch, summarizeBatch } from "../lib/progress";

const EMPTY = { order: [], states: {} };

// Per-item progress for one batch (files being uploaded, videos being
// imported). The component that shows the batch owns this; the code doing the
// work only ever sees `update`, so it knows nothing about how progress is
// displayed.
//
//   begin(items)        start a new batch, every item queued
//   update(id, update)  merge { status, message, percent } into one item
//   reset()             forget the batch (e.g. when its picker changes)
export function useBatchProgress() {
  const [batch, setBatch] = useState(EMPTY);

  const begin = useCallback((items) => setBatch(startBatch(items)), []);
  const update = useCallback(
    (id, change) => setBatch((current) => applyItemUpdate(current, id, change)),
    []
  );
  const reset = useCallback(() => setBatch(EMPTY), []);

  const summary = useMemo(() => summarizeBatch(batch), [batch]);

  return {
    items: batch.order,
    stateOf: (id) => batch.states[id],
    summary,
    begin,
    update,
    reset,
  };
}
