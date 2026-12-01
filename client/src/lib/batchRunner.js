import { ITEM_STATUS } from "./progress";

// Runs a batch of independent server operations one at a time, reporting each
// item's progress as it goes. Material uploads and the Canvas and Panopto
// imports all share this shape: each item is a slow request (parse, describe
// images, index), they go one by one so the server is not handed a burst, and
// one failure does not stop the rest.
//
// Kept free of React and of any particular endpoint: callers supply `run` and,
// optionally, `onError` to say what a failure means for their source.

/**
 * @template {{ id: string, name: string }} Item
 * @param {Item[]} items
 * @param {{
 *   run: (item: Item, report: (update: object) => void) => Promise<object|void>,
 *   onProgress?: (id: string, update: { status: string, message?: string, percent?: number }) => void,
 *   onError?: (error: Error, item: Item) => ({ recovered?: object, halt?: boolean } | void),
 *   activeStatus?: string,
 *   fallbackMessage?: string,
 * }} options
 *   - `run` does the work. `report` lets it refine the item's progress, e.g.
 *     upload percentage, or a move from uploading to processing. Whatever it
 *     resolves with is spread into that item's `succeeded` entry.
 *   - `onError` classifies a failure: `recovered` counts it as a success with
 *     that extra data (e.g. someone else already imported it); `halt` fails
 *     every later item with the same message without trying it (e.g. the LMS
 *     connection is gone, so they would all fail the same way).
 *   - `activeStatus` is the status an item enters when its turn comes.
 * @returns {Promise<{ succeeded: Array<object>, errors: Array<{ id, name, message }> }>}
 */
export async function runOneAtATime(
  items,
  {
    run,
    onProgress,
    onError,
    activeStatus = ITEM_STATUS.PROCESSING,
    fallbackMessage = "Failed",
  }
) {
  const succeeded = [];
  const errors = [];
  let haltMessage = null;

  const fail = (item, message) => {
    errors.push({ id: item.id, name: item.name, message });
    onProgress?.(item.id, { status: ITEM_STATUS.FAILED, message });
  };
  const succeed = (item, extra) => {
    succeeded.push({ id: item.id, name: item.name, ...(extra || {}) });
    onProgress?.(item.id, { status: ITEM_STATUS.DONE });
  };

  for (const item of items) {
    if (haltMessage) {
      fail(item, haltMessage);
      continue;
    }

    onProgress?.(item.id, { status: activeStatus });
    try {
      const extra = await run(item, (update) => onProgress?.(item.id, update));
      succeed(item, extra);
    } catch (error) {
      const outcome = onError?.(error, item) || {};
      if (outcome.recovered) {
        succeed(item, outcome.recovered);
        continue;
      }
      const message = error?.message || fallbackMessage;
      if (outcome.halt) haltMessage = message;
      fail(item, message);
    }
  }

  return { succeeded, errors };
}
