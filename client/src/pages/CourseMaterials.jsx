import { useEffect, useRef, useState } from "react";
import { useSelectedCourse } from "../stores/appStore";
import {
  useCourseMaterials,
  useUploadMaterials,
  useAddTextMaterial,
  useAddLinkMaterial,
  useUpdateMaterial,
  useRefetchLinkMaterial,
  useDeleteMaterial,
  useGenerateOutline,
} from "../hooks/useMaterials";
import { useCanvasStatus } from "../hooks/useCanvasIntegration";
import {
  useCanvasImportCourses,
  useImportCanvasFiles,
} from "../hooks/useCanvasMaterialImport";
import {
  canvasImportAvailable,
  describeCanvasImportResult,
} from "../lib/canvasMaterialImport";
import { usePanoptoStatus, useImportPanoptoSessions } from "../hooks/usePanopto";
import { describePanoptoImportResult, importedTranscripts } from "../lib/panoptoImport";
import { useCoInstructorAccess } from "../hooks/useCoInstructorAccess";
import { useTaAccess } from "../hooks/useTaAccess";
import {
  filterSupportedDocuments,
  getUploadValidationMessage,
  toUploadItems,
} from "../lib/materials";
import { COMPLETION_SETTLE_MS } from "../lib/progress";
import { useToast } from "../components/ui/Toast";
import { LoadingState, EmptyState } from "../components/ui/states";
import UploadSection from "./course-materials/UploadSection";
import MaterialCard from "./course-materials/MaterialCard";
import OutlineModal from "./course-materials/OutlineModal";
import CanvasImportModal from "./course-materials/CanvasImportModal";
import PanoptoImportModal from "./course-materials/PanoptoImportModal";
import TranscriptObjectivesModal from "./course-materials/TranscriptObjectivesModal";
import {
  MaterialFormModal,
  DeleteMaterialModal,
} from "./course-materials/MaterialModals";

const validateUrl = (content) => {
  if (!content) return "Please enter a URL";
  try {
    new URL(content);
    return null;
  } catch {
    return "Please enter a valid URL";
  }
};

// Maps the modal kind to the /api/material/update payload it produces.
const EDIT_CONFIG = {
  "text-edit": {
    documentType: "text",
    successMessage: "Textbook updated successfully",
    buildData: (content) => ({ textContent: content }),
    validate: (content) => (content ? null : "Please enter some content"),
  },
  "pdf-edit": {
    documentType: "pdf",
    successMessage: "PDF updated successfully",
    buildData: () => ({}),
    validate: () => null,
  },
  "file-edit": {
    documentType: "file",
    successMessage: "Material updated successfully",
    buildData: () => ({}),
    validate: () => null,
  },
  "link-edit": {
    documentType: "link",
    successMessage: "Link updated successfully",
    buildData: (content) => ({ url: content }),
    validate: validateUrl,
  },
};

export default function CourseMaterials() {
  const showToast = useToast();
  const selectedCourse = useSelectedCourse();
  const courseId = selectedCourse?.id;

  const [showUpload, setShowUpload] = useState(false);
  const [typeFilter, setTypeFilter] = useState("all");
  // { kind: 'text-add' | 'link-add' | 'text-edit' | 'file-edit' | 'link-edit' | 'delete' | 'outline' | 'canvas-import' | 'panopto-import' | 'transcript-objectives', material?, videos?, askFirst? }
  // Back from connecting Panopto (?panopto=import): reopen its picker.
  const [modal, setModal] = useState(() =>
    new URLSearchParams(window.location.search).get("panopto") === "import"
      ? { kind: "panopto-import" }
      : null
  );
  const autoShownRef = useRef(modal !== null);

  const { materials, isPending, isSuccess } = useCourseMaterials(courseId);

  // "From Canvas" (issue #141) is offered only when this instructor can use
  // it; otherwise upload and pasted text are the only ways in, as before.
  const canvas = useCanvasStatus();
  const canvasCourses = useCanvasImportCourses(courseId, {
    enabled: canvas.connected && canvas.capabilities.files,
  });
  const canvasAvailable = canvasImportAvailable(canvas, canvasCourses.courses);

  // "From Panopto" is offered wherever Panopto is configured; its picker asks
  // an instructor who has not connected yet to connect first.
  const panopto = usePanoptoStatus();

  // Learning objectives from Panopto transcripts (issue #218): only where the
  // deployment turns them on, and, being question generation work, under its
  // permission rather than this page's.
  const { can } = useCoInstructorAccess();
  const { canTa } = useTaAccess();
  const canMakeObjectives =
    panopto.objectives && can("questionGeneration") && canTa("questionGeneration");
  // Videos imported while the picker stayed open over a failed one: offered
  // objectives once the instructor closes the picker.
  const [objectiveOffer, setObjectiveOffer] = useState([]);
  const offerObjectives = (videos) =>
    setModal(videos.length > 0 ? { kind: "transcript-objectives", videos, askFirst: true } : null);

  // Drop ?panopto=import so a reload does not reopen the picker.
  useEffect(() => {
    const url = new URL(window.location.href);
    if (!url.searchParams.has("panopto")) return;
    url.searchParams.delete("panopto");
    window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
  }, []);

  // Show the upload section by default when the course has no materials yet
  useEffect(() => {
    if (!autoShownRef.current && isSuccess && materials.length === 0) {
      autoShownRef.current = true;
      setShowUpload(true);
    }
  }, [isSuccess, materials.length]);

  const filteredMaterials = materials.filter(
    (material) =>
      typeFilter === "all" ||
      (material.fileType || "").toLowerCase().includes(typeFilter)
  );

  /* ------------------------------ Mutations ------------------------------ */

  // A run that finished cleanly closes its panel after a short pause, so the
  // calm confirmation is seen rather than snatched away.
  const afterSettle = (close) => setTimeout(close, COMPLETION_SETTLE_MS);

  const uploadMutation = useUploadMaterials(courseId, {
    onSuccess: ({ uploaded, errors }) => {
      errors.forEach((error) =>
        showToast(`Failed to upload ${error.name}: ${error.message}`, "error")
      );
      if (uploaded > 0) {
        showToast(`${uploaded} file(s) uploaded successfully`, "success");
      }
      // Like the Canvas import: stays open when a file failed, so the reason
      // is visible next to it.
      if (errors.length === 0) afterSettle(() => setShowUpload(false));
    },
  });

  // Stays open when a file failed, so the reason is visible next to it and
  // the instructor can retry.
  const canvasImportMutation = useImportCanvasFiles(courseId, {
    onSuccess: (result) => {
      const { message, type } = describeCanvasImportResult(result);
      showToast(message, type);
      if (result.errors.length === 0) afterSettle(() => setModal(null));
    },
    onError: (error) =>
      showToast(error.message || "Error importing from Canvas. Please try again.", "error"),
  });

  // Like the Canvas import: stays open when a video failed. Once it closes,
  // the instructor is asked about objectives for every video it brought in.
  const panoptoImportMutation = useImportPanoptoSessions(courseId, {
    onSuccess: (result) => {
      const { message, type } = describePanoptoImportResult(result);
      showToast(message, type);
      const fresh = canMakeObjectives ? importedTranscripts(result) : [];
      const videos = [
        ...objectiveOffer.filter((video) => !fresh.some((other) => other.sourceId === video.sourceId)),
        ...fresh,
      ];
      if (result.errors.length === 0) {
        setObjectiveOffer([]);
        afterSettle(() => offerObjectives(videos));
      } else {
        setObjectiveOffer(videos);
      }
    },
    onError: (error) =>
      showToast(error.message || "Error importing from Panopto. Please try again.", "error"),
  });

  const addTextMutation = useAddTextMaterial(selectedCourse, {
    onSuccess: () => {
      setModal(null);
      setShowUpload(false);
      showToast("Text content added", "success");
    },
    onError: () => showToast("Error adding text content. Please try again.", "error"),
  });

  const addLinkMutation = useAddLinkMaterial(selectedCourse, {
    onSuccess: () => {
      setModal(null);
      setShowUpload(false);
      showToast("URL content added", "success");
    },
    onError: (error) =>
      showToast(error.message || "Error adding URL content. Please try again.", "error"),
  });

  const updateMutation = useUpdateMaterial(courseId, {
    onSuccess: (data, variables) => {
      if (!data.success) {
        showToast(data.error || "Failed to update material", "error");
        return;
      }
      setModal(null);
      showToast(EDIT_CONFIG[variables.kind]?.successMessage || "Material updated", "success");
    },
    onError: (error) =>
      showToast(error.message || "Error updating material. Please try again.", "error"),
  });

  const refetchMutation = useRefetchLinkMaterial(courseId, {
    onMutate: () => showToast("Refetching URL content...", "info"),
    onSuccess: () => showToast("Link content refetched successfully", "success"),
    onError: () =>
      showToast("Error refetching link content. Please try again.", "error"),
  });

  const deleteMutation = useDeleteMaterial(courseId, {
    onSuccess: () => showToast("Material deleted successfully", "success"),
    onError: () => showToast("Error deleting material. Please try again.", "error"),
  });

  const generateOutline = useGenerateOutline(courseId, {
    onSuccess: () => showToast("Outline generated", "success"),
    onError: (error) => showToast(error.message, "error"),
  });

  /* ------------------------------- Handlers ------------------------------ */

  // `progress` is the upload panel's batch tracker (useBatchProgress).
  const handleFiles = (rawFiles, progress, expectedType = null) => {
    const { validFiles, hasInvalid } = filterSupportedDocuments(
      Array.from(rawFiles),
      expectedType
    );
    if (hasInvalid) {
      showToast(getUploadValidationMessage(expectedType), "error");
    }
    if (validFiles.length === 0) return;
    if (!selectedCourse) {
      showToast(
        "Please select a course before uploading files for proper organization.",
        "warning"
      );
      return;
    }
    const items = toUploadItems(validFiles);
    progress.begin(items);
    uploadMutation.mutate({ items, onProgress: progress.update });
  };

  const handleModalSubmit = ({ title, content }) => {
    if (modal.kind === "text-add") {
      if (!title) {
        showToast("Please enter a document title", "error");
        return;
      }
      if (!content) {
        showToast("Please enter some content", "error");
        return;
      }
      if (!selectedCourse) {
        showToast("Please select a course first", "error");
        return;
      }
      addTextMutation.mutate({ documentTitle: title, textContent: content });
      return;
    }

    if (modal.kind === "link-add") {
      const validationError = validateUrl(content);
      if (validationError) {
        showToast(validationError, "error");
        return;
      }
      if (!selectedCourse) {
        showToast("Please select a course first", "error");
        return;
      }
      showToast("Fetching URL content...", "info");
      addLinkMutation.mutate({ documentTitle: title, url: content });
      return;
    }

    if (modal.kind.endsWith("-edit") && !title) {
      showToast("Please enter a document title", "error");
      return;
    }

    const config = EDIT_CONFIG[modal.kind];
    const validationError = config.validate(content);
    if (validationError) {
      showToast(validationError, "error");
      return;
    }
    if (modal.kind === "link-edit") showToast("Updating link...", "info");
    updateMutation.mutate({
      kind: modal.kind,
      sourceId: modal.material.sourceId,
      courseId: modal.material.courseId || courseId,
      documentType: config.documentType,
      documentData: config.buildData(content),
      documentTitle: title,
    });
  };

  const handleRefetch = (material) => {
    if (!material.sourceId || !material.fileContent) {
      showToast("Error: Material information not found", "error");
      return;
    }
    refetchMutation.mutate(material);
  };

  /* -------------------------------- Render ------------------------------- */

  return (
    <div className="mx-auto max-w-6xl p-4 md:p-8">
      <div className="mb-6 flex items-center justify-between">
        <h1 className="text-2xl font-bold text-ink">Course Materials</h1>
        <button
          type="button"
          onClick={() => setShowUpload((v) => !v)}
          className="inline-flex items-center gap-2 rounded-lg bg-primary px-5 py-2.5 font-medium text-white transition-colors hover:bg-primary-dark"
        >
          <i className={`fas ${showUpload ? "fa-times" : "fa-plus"}`} />
          <span>{showUpload ? "Hide Upload" : "Upload Materials"}</span>
        </button>
      </div>

      {showUpload && (
        <UploadSection
          open={showUpload}
          uploading={uploadMutation.isPending}
          canvasAvailable={canvasAvailable}
          panoptoAvailable={panopto.configured}
          onClose={() => setShowUpload(false)}
          onFiles={handleFiles}
          onAddContent={(contentType) => {
            setShowUpload(false);
            if (contentType === "canvas" || contentType === "panopto") {
              setModal({ kind: `${contentType}-import` });
              return;
            }
            // "url" → "link-add" is currently unreachable: the URL tile is
            // disabled in UploadSection for privacy reasons. Existing link
            // materials keep their edit/refetch flows.
            setModal({ kind: contentType === "url" ? "link-add" : "text-add" });
          }}
        />
      )}

      {/* Filter */}
      <div className="mb-6">
        <select
          aria-label="Filter materials by type"
          value={typeFilter}
          onChange={(event) => setTypeFilter(event.target.value)}
          className="rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm focus:border-primary focus:outline-none"
        >
          <option value="all">All Types</option>
          <option value="pdf">PDF</option>
          <option value="text">Textbook</option>
          <option value="word">Word Document</option>
          <option value="presentation">PowerPoint</option>
          <option value="link">Link</option>
        </select>
      </div>

      {/* Materials grid */}
      {isPending && courseId ? (
        <LoadingState label="Loading materials..." />
      ) : filteredMaterials.length === 0 ? (
        <EmptyState
          icon="fa-search"
          title="No materials found"
          message="Try adjusting your filters or search terms to find what you're looking for."
        />
      ) : (
        <div className="grid grid-cols-1 gap-5 md:grid-cols-2 xl:grid-cols-3">
          {filteredMaterials.map((material) => (
            <MaterialCard
              key={material.sourceId || material._id}
              material={material}
              onEdit={(kind, m) => setModal({ kind, material: m })}
              onRefetch={handleRefetch}
              onDelete={(m) => setModal({ kind: "delete", material: m })}
              onViewOutline={(m) => setModal({ kind: "outline", material: m })}
              onCreateObjectives={
                canMakeObjectives
                  ? (m) =>
                      setModal({
                        kind: "transcript-objectives",
                        videos: [{ sourceId: m.sourceId, documentTitle: m.documentTitle }],
                        askFirst: false,
                      })
                  : undefined
              }
            />
          ))}
        </div>
      )}

      {modal && !["delete", "outline", "canvas-import", "panopto-import", "transcript-objectives"].includes(modal.kind) && (
        <MaterialFormModal
          kind={modal.kind}
          material={modal.material}
          busy={
            addTextMutation.isPending ||
            addLinkMutation.isPending ||
            updateMutation.isPending
          }
          onClose={() => setModal(null)}
          onSubmit={handleModalSubmit}
        />
      )}

      {modal?.kind === "delete" && (
        <DeleteMaterialModal
          material={modal.material}
          onClose={() => setModal(null)}
          onConfirm={() => {
            setModal(null);
            deleteMutation.mutate(modal.material);
          }}
        />
      )}

      {modal?.kind === "canvas-import" && (
        <CanvasImportModal
          courseId={courseId}
          courses={canvasCourses.courses}
          importing={canvasImportMutation.isPending}
          onClose={() => setModal(null)}
          onImport={(canvasCourseId, files, onProgress) =>
            canvasImportMutation.mutate({ canvasCourseId, files, onProgress })
          }
        />
      )}

      {modal?.kind === "panopto-import" && courseId && (
        <PanoptoImportModal
          courseId={courseId}
          status={panopto}
          importing={panoptoImportMutation.isPending}
          onClose={() => {
            offerObjectives(objectiveOffer);
            setObjectiveOffer([]);
          }}
          onImport={(sessions, onProgress) =>
            panoptoImportMutation.mutate({ sessions, onProgress })
          }
        />
      )}

      {modal?.kind === "transcript-objectives" && selectedCourse && (
        <TranscriptObjectivesModal
          course={selectedCourse}
          videos={modal.videos}
          askFirst={modal.askFirst}
          onClose={() => setModal(null)}
        />
      )}

      {modal?.kind === "outline" && (
        <OutlineModal
          material={modal.material}
          onClose={() => setModal(null)}
          onGenerate={(sourceId) => generateOutline.mutate(sourceId)}
          generating={generateOutline.isPending}
        />
      )}
    </div>
  );
}
