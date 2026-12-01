import { describe, expect, it } from "@jest/globals";
import {
  ITEM_STATUS,
  applyItemUpdate,
  describeBatchDone,
  estimateRemainingMs,
  formatElapsed,
  formatRemaining,
  progressPercent,
  startBatch,
  summarizeBatch,
} from "../../client/src/lib/progress.js";

describe("progressPercent", () => {
  it("rounds and clamps to 0–100", () => {
    expect(progressPercent(1, 3)).toBe(33);
    expect(progressPercent(5, 4)).toBe(100);
    expect(progressPercent(-1, 4)).toBe(0);
  });

  it("never shows 100% before the work is complete", () => {
    expect(progressPercent(996, 1000)).toBe(99);
    expect(progressPercent(1000, 1000)).toBe(100);
  });

  it("reads a missing or zero total as 0, not NaN", () => {
    expect(progressPercent(3, 0)).toBe(0);
    expect(progressPercent(3, undefined)).toBe(0);
  });
});

describe("estimateRemainingMs", () => {
  it("extrapolates from the average pace so far", () => {
    expect(estimateRemainingMs({ startedAt: 1000, now: 11000, completed: 2, total: 6 })).toBe(20000);
  });

  it("gives no estimate before anything has finished", () => {
    expect(estimateRemainingMs({ startedAt: 1000, now: 9000, completed: 0, total: 6 })).toBeNull();
  });

  it("gives no estimate without a known total or start", () => {
    expect(estimateRemainingMs({ startedAt: 1000, now: 9000, completed: 1 })).toBeNull();
    expect(estimateRemainingMs({ startedAt: null, now: 9000, completed: 1, total: 2 })).toBeNull();
  });

  it("is zero once everything is done", () => {
    expect(estimateRemainingMs({ startedAt: 1, now: 9, completed: 4, total: 4 })).toBe(0);
  });
});

describe("formatRemaining", () => {
  it("says it is estimating when there is no estimate", () => {
    expect(formatRemaining(null)).toBe("Estimating time left…");
  });

  it("rounds seconds up to fives and minutes to the nearest one", () => {
    expect(formatRemaining(2000)).toBe("About 5 seconds left");
    expect(formatRemaining(41000)).toBe("About 45 seconds left");
    expect(formatRemaining(75000)).toBe("About 1 minute left");
    expect(formatRemaining(200000)).toBe("About 3 minutes left");
  });

  it("says almost done at zero", () => {
    expect(formatRemaining(0)).toBe("Almost done");
  });
});

describe("formatElapsed", () => {
  it("formats minutes and hours as a clock", () => {
    expect(formatElapsed(7000)).toBe("0:07");
    expect(formatElapsed(165000)).toBe("2:45");
    expect(formatElapsed(3723000)).toBe("1:02:03");
  });
});

describe("batch state", () => {
  const items = [
    { id: "a", name: "a.pdf", size: 10, file: {} },
    { id: "b", name: "b.pdf", size: 20, file: {} },
    { id: "c", name: "c.pdf", size: 30, file: {} },
  ];

  it("starts every item queued, in order, without carrying the file", () => {
    const batch = startBatch(items);
    expect(batch.order).toEqual([
      { id: "a", name: "a.pdf", size: 10 },
      { id: "b", name: "b.pdf", size: 20 },
      { id: "c", name: "c.pdf", size: 30 },
    ]);
    expect(batch.states.b).toEqual({ status: ITEM_STATUS.QUEUED });
  });

  it("restarts the stage clock and drops the old percent on a status change", () => {
    let batch = startBatch(items);
    batch = applyItemUpdate(batch, "a", { status: ITEM_STATUS.UPLOADING }, 100);
    batch = applyItemUpdate(batch, "a", { percent: 60 }, 200);
    expect(batch.states.a).toEqual({ status: ITEM_STATUS.UPLOADING, stageStartedAt: 100, percent: 60 });

    batch = applyItemUpdate(batch, "a", { status: ITEM_STATUS.PROCESSING }, 300);
    expect(batch.states.a).toEqual({ status: ITEM_STATUS.PROCESSING, stageStartedAt: 300 });
  });

  it("summarizes finished, failed and the position being worked on", () => {
    let batch = startBatch(items);
    batch = applyItemUpdate(batch, "a", { status: ITEM_STATUS.DONE });
    batch = applyItemUpdate(batch, "b", { status: ITEM_STATUS.FAILED, message: "nope" });
    batch = applyItemUpdate(batch, "c", { status: ITEM_STATUS.PROCESSING });
    expect(summarizeBatch(batch)).toEqual({ total: 3, finished: 2, failed: 1, succeeded: 1, position: 3 });
  });

  it("never reports a position past the end", () => {
    let batch = startBatch(items.slice(0, 1));
    batch = applyItemUpdate(batch, "a", { status: ITEM_STATUS.DONE });
    expect(summarizeBatch(batch).position).toBe(1);
  });
});

describe("describeBatchDone", () => {
  it("confirms a clean run calmly", () => {
    expect(describeBatchDone({ total: 3, failed: 0, succeeded: 3 }, "file", "uploaded")).toBe(
      "All 3 files uploaded"
    );
    expect(describeBatchDone({ total: 1, failed: 0, succeeded: 1 }, "video", "imported")).toBe(
      "1 video imported"
    );
  });

  it("leads with what worked, then how many need another try", () => {
    expect(describeBatchDone({ total: 4, failed: 1, succeeded: 3 }, "file", "uploaded")).toBe(
      "3 of 4 files uploaded · 1 needs another try"
    );
    expect(describeBatchDone({ total: 4, failed: 2, succeeded: 2 }, "file", "uploaded")).toBe(
      "2 of 4 files uploaded · 2 need another try"
    );
  });

  it("is empty for an empty batch", () => {
    expect(describeBatchDone({ total: 0, failed: 0, succeeded: 0 }, "file", "uploaded")).toBe("");
  });
});
