import { describe, expect, it, jest } from "@jest/globals";
import { runOneAtATime } from "../../client/src/lib/batchRunner.js";
import { ITEM_STATUS } from "../../client/src/lib/progress.js";

const items = [
  { id: "1", name: "one" },
  { id: "2", name: "two" },
  { id: "3", name: "three" },
];

describe("runOneAtATime", () => {
  it("runs items strictly one after another, in order", async () => {
    const log = [];
    await runOneAtATime(items, {
      run: async (item) => {
        log.push(`start ${item.id}`);
        await Promise.resolve();
        log.push(`end ${item.id}`);
      },
    });
    expect(log).toEqual(["start 1", "end 1", "start 2", "end 2", "start 3", "end 3"]);
  });

  it("reports each item active, then done or failed, and keeps going past a failure", async () => {
    const onProgress = jest.fn();
    const result = await runOneAtATime(items, {
      onProgress,
      run: async (item) => {
        if (item.id === "2") throw new Error("bad file");
        return { extra: item.id };
      },
    });

    expect(result.succeeded).toEqual([
      { id: "1", name: "one", extra: "1" },
      { id: "3", name: "three", extra: "3" },
    ]);
    expect(result.errors).toEqual([{ id: "2", name: "two", message: "bad file" }]);
    expect(onProgress.mock.calls).toEqual([
      ["1", { status: ITEM_STATUS.PROCESSING }],
      ["1", { status: ITEM_STATUS.DONE }],
      ["2", { status: ITEM_STATUS.PROCESSING }],
      ["2", { status: ITEM_STATUS.FAILED, message: "bad file" }],
      ["3", { status: ITEM_STATUS.PROCESSING }],
      ["3", { status: ITEM_STATUS.DONE }],
    ]);
  });

  it("passes the item's own reports through, under its id", async () => {
    const onProgress = jest.fn();
    await runOneAtATime(items.slice(0, 1), {
      onProgress,
      activeStatus: ITEM_STATUS.UPLOADING,
      run: async (_item, report) => {
        report({ percent: 50 });
        report({ status: ITEM_STATUS.PROCESSING });
      },
    });
    expect(onProgress.mock.calls).toEqual([
      ["1", { status: ITEM_STATUS.UPLOADING }],
      ["1", { percent: 50 }],
      ["1", { status: ITEM_STATUS.PROCESSING }],
      ["1", { status: ITEM_STATUS.DONE }],
    ]);
  });

  it("counts a recovered failure as a success with the recovered data", async () => {
    const result = await runOneAtATime(items.slice(0, 1), {
      run: async () => {
        throw new Error("already there");
      },
      onError: () => ({ recovered: { material: "m-1" } }),
    });
    expect(result.succeeded).toEqual([{ id: "1", name: "one", material: "m-1" }]);
    expect(result.errors).toEqual([]);
  });

  it("on halt, fails every later item with the same message without running it", async () => {
    const run = jest.fn(async () => {
      throw new Error("Canvas connection lost");
    });
    const result = await runOneAtATime(items, { run, onError: () => ({ halt: true }) });

    expect(run).toHaveBeenCalledTimes(1);
    expect(result.errors.map((error) => error.message)).toEqual([
      "Canvas connection lost",
      "Canvas connection lost",
      "Canvas connection lost",
    ]);
  });

  it("falls back to the given message for an error without one", async () => {
    const result = await runOneAtATime(items.slice(0, 1), {
      fallbackMessage: "Import failed",
      run: async () => {
        throw {};
      },
    });
    expect(result.errors[0].message).toBe("Import failed");
  });
});
