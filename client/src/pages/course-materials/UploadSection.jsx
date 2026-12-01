import { useRef, useState } from "react";
import Modal from "../../components/ui/Modal";
import { ItemProgress, ItemStatusIcon, RunProgress } from "../../components/ui/progress";
import { useBatchProgress } from "../../hooks/useBatchProgress";
import { formatFileSize } from "../../lib/format";
import { ITEM_STATUS, describeBatchDone } from "../../lib/progress";
import {
  MATERIAL_UPLOAD_TYPES,
  SUPPORTED_DOCUMENT_ACCEPT,
} from "../../lib/materials";

// URL ingestion is disabled for privacy reasons — fetching arbitrary external
// pages could leak course context to third parties. Re-enable by adding a
// { type: "url", ... } method tile and restoring the link-add flow.
const METHOD_TILES = [
  {
    type: "file",
    icon: "fa-cloud-upload-alt",
    label: "Upload File",
    hint: "PDF, DOCX, or PowerPoint",
  },
  {
    type: "text",
    icon: "fa-file-alt",
    label: "Text",
    hint: "Paste content directly",
  },
];

// Offered only to an instructor who can use it (see canvasImportAvailable):
// Canvas connected, file scopes enabled, and a section of theirs linked.
const CANVAS_TILE = {
  type: "canvas",
  icon: "fa-graduation-cap",
  label: "From Canvas",
  hint: "Pick files from your Canvas course",
};

// Offered wherever this deployment has Panopto configured; the picker asks an
// instructor who has not connected yet to connect first.
const PANOPTO_TILE = {
  type: "panopto",
  icon: "fa-video",
  label: "From Panopto",
  hint: "Import a video's captions",
};

const SUPPORTED_FORMATS = Object.values(MATERIAL_UPLOAD_TYPES);

// Columns for 2, 3 or 4 method tiles.
const TILE_GRID = {
  2: "sm:grid-cols-2",
  3: "sm:grid-cols-3",
  4: "sm:grid-cols-2 lg:grid-cols-4",
};

// Two-step upload modal: pick a method (file upload, pasted text, and Canvas
// or Panopto when available), then the file step exposes the drag-and-drop
// zone for every supported format.
export default function UploadSection({
  open,
  uploading,
  canvasAvailable = false,
  panoptoAvailable = false,
  onClose,
  onFiles,
  onAddContent,
}) {
  const fileInputRef = useRef(null);
  const [dragOver, setDragOver] = useState(false);
  // "choose" shows the method tiles; "file" shows the drop zone.
  const [step, setStep] = useState("choose");
  // Per-file progress of the latest upload; the page starts it (begin) and
  // the upload reports into it (update).
  const progress = useBatchProgress();

  const tiles = [
    ...METHOD_TILES,
    ...(canvasAvailable ? [CANVAS_TILE] : []),
    ...(panoptoAvailable ? [PANOPTO_TILE] : []),
  ];

  const handleFiles = (files) => {
    if (!files || files.length === 0) return;
    onFiles(files, progress);
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Upload Materials"
      wide
      footer={
        <button
          type="button"
          onClick={onClose}
          className="rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-ink transition-colors hover:bg-gray-50"
        >
          Close
        </button>
      }
    >
      {step === "choose" ? (
        <div className={`grid grid-cols-1 gap-4 ${TILE_GRID[tiles.length]}`}>
          {tiles.map((tile) => (
            <button
              key={tile.type}
              type="button"
              onClick={() =>
                tile.type === "file" ? setStep("file") : onAddContent(tile.type)
              }
              className="flex flex-col items-center gap-2 rounded-lg border-2 border-dashed border-gray-300 bg-white p-8 transition-all hover:-translate-y-0.5 hover:border-primary hover:shadow-md"
            >
              <i className={`fas ${tile.icon} text-3xl text-primary`} />
              <span className="font-medium text-ink">{tile.label}</span>
              <span className="text-center text-sm text-muted">{tile.hint}</span>
            </button>
          ))}
        </div>
      ) : (
        <div className="space-y-4">
          {!uploading && (
            <button
              type="button"
              onClick={() => setStep("choose")}
              className="inline-flex items-center gap-2 text-sm font-medium text-muted transition-colors hover:text-ink"
            >
              <i className="fas fa-arrow-left" aria-hidden="true" />
              <span>Back</span>
            </button>
          )}

          <div
            onDragOver={(event) => {
              event.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={(event) => {
              event.preventDefault();
              setDragOver(false);
            }}
            onDrop={(event) => {
              event.preventDefault();
              setDragOver(false);
              if (!uploading) handleFiles(event.dataTransfer.files);
            }}
            className={`rounded-lg border-2 border-dashed bg-white p-10 text-center transition-colors ${
              dragOver ? "border-primary bg-primary/5" : "border-gray-300"
            } ${uploading ? "pointer-events-none" : ""}`}
          >
            {uploading ? (
              <RunProgress
                active
                label={`Uploading file ${progress.summary.position} of ${progress.summary.total}`}
                completed={progress.summary.finished}
                total={progress.summary.total}
                unit="files done"
                hint="Each file is read, its images described, and indexed before the next one starts. Large PDFs can take a few minutes."
                className="text-left"
              />
            ) : (
              <>
                <i className="fas fa-cloud-upload-alt mb-3 text-4xl text-primary" />
                <p className="mb-4 text-muted">Drag and drop or choose file</p>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="rounded-lg bg-primary px-5 py-2.5 font-medium text-white transition-colors hover:bg-primary-dark"
                >
                  Choose file
                </button>
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  accept={SUPPORTED_DOCUMENT_ACCEPT}
                  className="hidden"
                  onChange={(event) => {
                    handleFiles(event.target.files);
                    event.target.value = "";
                  }}
                />
              </>
            )}
          </div>

          {progress.items.length > 0 && !uploading && (
            <RunProgress
              active={false}
              finished
              needsAttention={progress.summary.failed > 0}
              label="Upload"
              doneLabel={describeBatchDone(progress.summary, "file", "uploaded")}
              completed={progress.summary.finished}
              total={progress.summary.total}
            />
          )}

          {progress.items.length > 0 && (
            <UploadFileList items={progress.items} stateOf={progress.stateOf} />
          )}

          <div className="flex items-center justify-center gap-6 text-sm text-muted">
            <span>Supported formats:</span>
            {SUPPORTED_FORMATS.map((format) => (
              <span key={format.label} className="inline-flex items-center gap-1.5">
                <i className={`fas ${format.icon} text-primary`} aria-hidden="true" />
                {format.label}
              </span>
            ))}
          </div>
        </div>
      )}
    </Modal>
  );
}

// One row per file in the current (or last) upload: its status, and while it
// is in flight, its own bar for the stage it is in.
function UploadFileList({ items, stateOf }) {
  return (
    <ul
      aria-label="Files in this upload"
      className="max-h-[40vh] divide-y divide-gray-100 overflow-y-auto rounded-lg border border-gray-200"
    >
      {items.map((item) => {
        const state = stateOf(item.id);
        return (
          <li key={item.id} className="flex items-start gap-3 px-3 py-2.5">
            <ItemStatusIcon status={state?.status} className="mt-1" />
            <span className="min-w-0 flex-1">
              <span className="block truncate font-medium text-ink" title={item.name}>
                {item.name}
              </span>
              <span className="block text-xs text-muted">
                {item.size ? formatFileSize(item.size) : ""}
              </span>
              <ItemProgress
                name={item.name}
                state={state}
                processingText="Reading text and describing images"
              />
              {state?.status === ITEM_STATUS.FAILED && state.message && (
                <span className="mt-0.5 block text-xs text-warning">{state.message}</span>
              )}
            </span>
          </li>
        );
      })}
    </ul>
  );
}
