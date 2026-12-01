import { useId, useMemo, useState } from "react";
import Modal from "../../components/ui/Modal";
import { ItemProgress, ItemStatusIcon, RunProgress } from "../../components/ui/progress";
import { useBatchProgress } from "../../hooks/useBatchProgress";
import { ITEM_STATUS, describeBatchDone } from "../../lib/progress";
import { LoadingRow } from "../../components/ui/states";
import { useCanvasCourseFiles } from "../../hooks/useCanvasMaterialImport";
import {
  canvasCourseLabel,
  canvasFileNote,
  canvasFileSelectable,
  filterCanvasFiles,
} from "../../lib/canvasMaterialImport";
import { formatDate, formatFileSize } from "../../lib/format";
import { getMaterialTypeMeta } from "../../lib/materials";
import { pluralize } from "../../lib/lmsRosterSync";

const KIND_LABELS = { pdf: "PDF", docx: "Word", pptx: "PowerPoint", txt: "Text" };

const inputClass =
  "w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-primary focus:outline-none";
const btnSecondary =
  "rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-ink transition-colors hover:bg-gray-50 disabled:opacity-60";
const btnPrimary =
  "rounded-lg bg-primary px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-primary-dark disabled:opacity-60";

// How this picker names the shared item statuses to screen readers.
const STATUS_LABELS = { processing: "Importing", done: "Imported" };

// Picker for importing Canvas course files into Course Materials (issue #141).
// Mount it only while open: the selection and per-file progress live here.
export default function CanvasImportModal({ courseId, courses, importing, onImport, onClose }) {
  const [canvasCourseId, setCanvasCourseId] = useState(courses[0]?.id || "");
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState(() => new Set());
  // Per-file import status, kept for the latest run.
  const progress = useBatchProgress();
  const courseFieldId = useId();
  const searchFieldId = useId();

  const { files, maxFileBytes, isPending, isFetching, error } = useCanvasCourseFiles(
    courseId,
    canvasCourseId
  );

  const canvasCourse = courses.find((course) => course.id === canvasCourseId);
  const visibleFiles = useMemo(() => filterCanvasFiles(files, search), [files, search]);
  const selectableVisible = visibleFiles.filter(canvasFileSelectable);
  const chosen = files.filter((file) => selected.has(file.id) && canvasFileSelectable(file));
  const allVisibleSelected =
    selectableVisible.length > 0 && selectableVisible.every((file) => selected.has(file.id));

  const toggle = (fileId) =>
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(fileId)) next.delete(fileId);
      else next.add(fileId);
      return next;
    });

  const toggleAllVisible = () =>
    setSelected((current) => {
      const next = new Set(current);
      for (const file of selectableVisible) {
        if (allVisibleSelected) next.delete(file.id);
        else next.add(file.id);
      }
      return next;
    });

  const changeCourse = (id) => {
    setCanvasCourseId(id);
    setSelected(new Set());
    progress.reset();
    setSearch("");
  };

  const startImport = () => {
    progress.begin(chosen);
    onImport(canvasCourseId, chosen, (fileId, update) => {
      progress.update(fileId, update);
      // A file that made it in needs no second try; a failed one stays picked.
      if (update.status === ITEM_STATUS.DONE) {
        setSelected((current) => {
          const next = new Set(current);
          next.delete(fileId);
          return next;
        });
      }
    });
  };

  const { position, total, finished } = progress.summary;

  return (
    <Modal
      open
      onClose={importing ? undefined : onClose}
      title="Import from Canvas"
      wide
      footer={
        <>
          <span className="mr-auto self-center text-sm text-muted" aria-live="polite">
            {!importing && chosen.length > 0
              ? `${pluralize(chosen.length, "file")} selected`
              : ""}
          </span>
          <button type="button" onClick={onClose} disabled={importing} className={btnSecondary}>
            Close
          </button>
          <button
            type="button"
            onClick={startImport}
            disabled={importing || chosen.length === 0}
            className={btnPrimary}
          >
            {importing
              ? "Importing..."
              : chosen.length > 0
                ? `Import ${pluralize(chosen.length, "file")}`
                : "Import"}
          </button>
        </>
      }
    >
      <div className="space-y-4">
        {!importing && total > 0 && (
          <RunProgress
            active={false}
            finished
            needsAttention={progress.summary.failed > 0}
            label="Import"
            doneLabel={describeBatchDone(progress.summary, "file", "imported")}
            completed={finished}
            total={total}
          />
        )}
        {importing && total > 0 && (
          <RunProgress
            active
            label={`Importing file ${position} of ${total}`}
            completed={finished}
            total={total}
            unit="done"
            hint="Each file is read and indexed before the next one starts. This can take a minute per file."
          />
        )}
        {courses.length > 1 ? (
          <div>
            <label htmlFor={courseFieldId} className="mb-1 block text-sm font-semibold text-ink">
              Canvas course
            </label>
            <select
              id={courseFieldId}
              value={canvasCourseId}
              disabled={importing}
              onChange={(event) => changeCourse(event.target.value)}
              className={inputClass}
            >
              {courses.map((course) => (
                <option key={course.id} value={course.id}>
                  {canvasCourseLabel(course)}
                </option>
              ))}
            </select>
          </div>
        ) : (
          <p className="text-sm text-muted">
            Files from the Canvas course{" "}
            <span className="font-semibold text-ink">{canvasCourseLabel(canvasCourse)}</span>,
            which your section is linked to.
          </p>
        )}

        <div>
          <label htmlFor={searchFieldId} className="sr-only">
            Search files by name
          </label>
          <input
            id={searchFieldId}
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search files by name..."
            className={inputClass}
          />
        </div>

        {isPending ? (
          <LoadingRow label="Loading files from Canvas..." />
        ) : error ? (
          <div role="alert" className="rounded-lg border border-danger/30 bg-danger/5 p-4 text-sm text-ink">
            <p>{error.message || "Could not load files from Canvas."}</p>
            {error.body?.connected === false && (
              <a
                href="/settings?canvas=connect"
                className="mt-2 inline-flex items-center gap-1.5 font-medium text-primary hover:underline"
              >
                <i className="fas fa-plug" aria-hidden="true" /> Reconnect Canvas in Settings
              </a>
            )}
          </div>
        ) : files.length === 0 ? (
          <p className="rounded-lg border border-dashed border-gray-300 p-6 text-center text-sm text-muted">
            This Canvas course has no PDF, Word, PowerPoint or text files.
          </p>
        ) : (
          <div>
            <div className="mb-2 flex items-center justify-between text-sm">
              <label className="inline-flex items-center gap-2 font-medium text-ink">
                <input
                  type="checkbox"
                  checked={allVisibleSelected}
                  disabled={importing || selectableVisible.length === 0}
                  onChange={toggleAllVisible}
                  className="h-4 w-4 accent-primary"
                />
                Select all
              </label>
              <span className="text-muted">
                {isFetching ? "Refreshing..." : `${pluralize(visibleFiles.length, "file")}, newest first`}
              </span>
            </div>

            {visibleFiles.length === 0 ? (
              <p className="rounded-lg border border-dashed border-gray-300 p-6 text-center text-sm text-muted">
                No files match &ldquo;{search.trim()}&rdquo;.
              </p>
            ) : (
              <ul className="max-h-[45vh] divide-y divide-gray-100 overflow-y-auto rounded-lg border border-gray-200">
                {visibleFiles.map((file) => {
                  const selectable = canvasFileSelectable(file);
                  const meta = getMaterialTypeMeta(file.mimeType);
                  const state = progress.stateOf(file.id);
                  const note = state?.status === ITEM_STATUS.FAILED ? state.message : canvasFileNote(file, maxFileBytes);
                  return (
                    <li key={file.id}>
                      <label
                        className={`flex items-start gap-3 px-3 py-2.5 ${
                          selectable && !importing ? "cursor-pointer hover:bg-gray-50" : ""
                        } ${selectable ? "" : "bg-gray-50"}`}
                      >
                        <input
                          type="checkbox"
                          checked={selectable && selected.has(file.id)}
                          disabled={!selectable || importing}
                          onChange={() => toggle(file.id)}
                          className="mt-1 h-4 w-4 shrink-0 accent-primary"
                        />
                        <span
                          className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${meta.badgeClasses}`}
                          aria-hidden="true"
                        >
                          <i className={`fas ${meta.icon}`} />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className={`block truncate font-medium ${selectable ? "text-ink" : "text-muted"}`} title={file.name}>
                            {file.name}
                          </span>
                          <span className="block text-xs text-muted">
                            {[
                              KIND_LABELS[file.kind],
                              file.size ? formatFileSize(file.size) : "",
                              file.updatedAt ? `Updated ${formatDate(file.updatedAt)}` : "",
                            ]
                              .filter(Boolean)
                              .join(" · ")}
                          </span>
                          <ItemProgress name={file.name} state={state} processingText="Importing" />
                          {note && (
                            <span
                              className={`mt-0.5 block text-xs ${
                                state?.status === ITEM_STATUS.FAILED ? "text-warning" : "text-muted"
                              }`}
                            >
                              {note}
                            </span>
                          )}
                        </span>
                        <ItemStatusIcon status={state?.status} labels={STATUS_LABELS} className="mt-1" />
                      </label>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}
