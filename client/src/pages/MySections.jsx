import { useMemo, useState } from "react";
import { useSelectedCourseId } from "../stores/appStore";
import { useAcademicPeriods, useInstructorSections } from "../hooks/useUbc";
import {
  useCourse,
  useCourseSections,
  useMyCourseSections,
  useAddSections,
  useRecycleSection,
  useSyncSectionStudents,
} from "../hooks/useSections";
import { useToast } from "../components/ui/Toast";
import { ConfirmModal } from "../components/ui/Modal";
import { LoadingState, EmptyState } from "../components/ui/states";
import CanvasSectionLinkModal from "../components/lms/CanvasSectionLinkModal";
import MoodleSectionLinkModal from "../components/lms/MoodleSectionLinkModal";
import RosterSyncConfirmModal from "../components/lms/RosterSyncConfirmModal";
import LinkedSectionAssignmentsPrompt from "../components/lms/LinkedSectionAssignmentsPrompt";
import { canvasAssignmentsEnabled } from "../lib/canvasAssignments";
import {
  useCanvasStatus,
  useSyncCanvasSectionStudents,
} from "../hooks/useCanvasIntegration";
import { useMoodleStatus } from "../hooks/useMoodleIntegration";
import { useConfirmLmsSectionLink, useUnlinkLmsSection } from "../hooks/useLmsSectionLink";
import { prettyPeriod } from "../lib/academicPeriod";
import {
  CANVAS_ROSTER_SYNC_DISABLED_NOTE,
  canvasSyncRowState,
  describeCanvasSyncResult,
  formatLastSynced,
  sectionSyncMode,
} from "../lib/lmsRosterSync";

const headClass =
  "border-b border-gray-200 px-4 py-3 text-left text-sm font-semibold text-muted";
const cellClass = "border-b border-gray-100 px-4 py-3 text-sm";
const rowButtonClass =
  "inline-flex items-center gap-1.5 rounded-lg border border-primary/40 px-3 py-1.5 text-xs font-medium text-primary transition-colors hover:bg-primary/5 aria-disabled:cursor-not-allowed aria-disabled:opacity-50";
// Long enough to read a sync summary with notes.
const SYNC_TOAST_MS = 8000;

export default function MySections() {
  const showToast = useToast();
  const courseId = useSelectedCourseId();

  const { course, isPending: coursePending } = useCourse(courseId);
  const { sections: mySections, isPending: sectionsPending } =
    useMyCourseSections(courseId);
  // All sections already linked to the course (by any instructor). Used only to
  // infer the academic period the course runs in, so a co-instructor who hasn't
  // linked a section yet doesn't have to re-pick it.
  const { sections: allCourseSections } = useCourseSections(courseId);

  // Add-section form state
  const [period, setPeriod] = useState("");
  const [selectedIds, setSelectedIds] = useState([]);
  const [syncStudents, setSyncStudents] = useState(false);
  const [recycleTarget, setRecycleTarget] = useState(null);
  const [canvasLinkTarget, setCanvasLinkTarget] = useState(null);
  const [moodleLinkTarget, setMoodleLinkTarget] = useState(null);
  const [unlinkTarget, setUnlinkTarget] = useState(null);
  // A section just linked to Canvas, while GRASP asks about the quizzes
  // already scheduled on it (issue #125).
  const [assignmentPromptSection, setAssignmentPromptSection] = useState(null);
  // { section, reason, plan } while a Canvas sync waits for the instructor
  // to review its drops; nothing has been applied yet.
  const [syncConfirm, setSyncConfirm] = useState(null);

  const canvasStatus = useCanvasStatus();
  const moodleStatus = useMoodleStatus();
  const showCanvasIntegration = canvasStatus.configured || canvasStatus.isError;
  const showMoodleIntegration = moodleStatus.configured || moodleStatus.isError;
  const showLmsColumn =
    showCanvasIntegration ||
    showMoodleIntegration ||
    mySections.some((section) => !!section.lmsLink);

  // If sections are already linked, infer the academic period from them — no need
  // to ask. Prefer the viewer's own linked sections, but fall back to any section
  // already linked to the course (e.g. by the owner) so a newly-added co-instructor
  // inherits the course's period instead of being prompted to choose it.
  const periodSource =
    mySections.length > 0 ? mySections[0] : allCourseSections[0] || null;
  const inferredPeriod = periodSource?.academicPeriod || null;
  const inferredPeriodName = periodSource
    ? periodSource.academicPeriodName || prettyPeriod(periodSource)
    : null;
  const effectivePeriod = inferredPeriod || period;

  const { periods } = useAcademicPeriods(course?.campus);
  const { sections: instructorSections, isPending: instructorLoading } =
    useInstructorSections(effectivePeriod);

  const periodName = useMemo(
    () => inferredPeriodName || periods.find((p) => p.key === period)?.title || "",
    [inferredPeriodName, periods, period]
  );

  // Sections selectable to add: same UBC course as this shell, not already added.
  const availableSections = useMemo(() => {
    const existing = new Set(mySections.map((s) => s.sectionId));
    const expected = course?.ubcCourseId;
    return instructorSections.filter((s) => {
      const sectionCourseId = `${s.courseSubject}|${s.courseNumber}`;
      const sameCourse =
        !expected || sectionCourseId === expected || s.ubcCourseId === expected;
      return sameCourse && !existing.has(s.key);
    });
  }, [instructorSections, mySections, course]);

  const addMutation = useAddSections(courseId, {
    onSuccess: (data, variables) => {
      const takenOver = data?.takenOver?.length || 0;
      showToast(
        takenOver > 0
          ? `Successfully added ${variables.sectionIds.length} section(s). You now own ${takenOver} section(s) another instructor had added; keep or remove any LMS link they made.`
          : `Successfully added ${variables.sectionIds.length} section(s).`,
        "success"
      );
      setPeriod("");
      setSelectedIds([]);
      setSyncStudents(false);
    },
    onError: (error) => showToast(error.message || "Failed to add sections", "error"),
  });

  const recycleMutation = useRecycleSection(courseId, {
    onSuccess: () => showToast("Section recycled and removed.", "success"),
    onError: (error) =>
      showToast(error.message || "Failed to recycle section", "error"),
  });

  const academicSyncMutation = useSyncSectionStudents(courseId, {
    onSuccess: (data) =>
      showToast(
        `Students synced${data?.syncResult?.added != null ? ` — ${data.syncResult.added} added` : ""}.`,
        "success"
      ),
    onError: (error) =>
      showToast(error.message || "Failed to sync students", "error"),
  });

  const canvasSyncMutation = useSyncCanvasSectionStudents(courseId, {
    onSuccess: (data, variables) => {
      if (data?.status === "confirmation-required") {
        setSyncConfirm({
          section: variables.section,
          reason: data.reason,
          plan: data.plan,
        });
        return;
      }
      const { message, type, hasNotes } = describeCanvasSyncResult(data?.summary);
      showToast(message, type, hasNotes ? SYNC_TOAST_MS : undefined);
    },
    // A 401 with connected:false also flips canvasStatus to disconnected (see
    // the hook), so the row swaps this button for "Connect Canvas".
    onError: (error) =>
      showToast(
        error.body?.connected === false
          ? "Canvas rejected the request. Use \"Connect Canvas\" on this section to reconnect, then sync again. If this keeps happening, the GRASP Canvas developer key may be missing a permission."
          : error.message || "Failed to sync students from Canvas",
        "error",
        SYNC_TOAST_MS
      ),
  });

  const isAcademicSyncing = (section) =>
    academicSyncMutation.isPending &&
    academicSyncMutation.variables?.sectionId === section.sectionId;
  // One Canvas sync at a time on this page (see canvasSyncRowState).
  const canvasSyncBusy = canvasSyncMutation.isPending;
  const isCanvasSyncing = (section) =>
    canvasSyncRowState(canvasSyncMutation, section).syncing;

  // Which per-row sync a section gets (see sectionSyncMode): Canvas-linked
  // sections sync from Canvas whenever Canvas is configured here (and only when
  // this instructor is connected and the deployment's scopes allow it);
  // everything else keeps the UBC Academic API sync.
  const syncModeFor = (section) =>
    sectionSyncMode(section, {
      pending: canvasStatus.isPending,
      enabled: showCanvasIntegration,
      connected: canvasStatus.connected,
      capabilities: canvasStatus.capabilities,
    });
  // A connected instructor on a deployment whose Canvas scopes leave out
  // linking gets no Link/Change/Switch Canvas button.
  const canLinkCanvas = canvasStatus.capabilities.link;

  const startCanvasSync = (section, extra = {}) =>
    canvasSyncMutation.mutate({ sectionId: section.sectionId, section, ...extra });

  const unlinkMutation = useUnlinkLmsSection(courseId, {
    onSuccess: () => showToast("LMS section link removed", "success"),
    onError: (error) =>
      showToast(error.message || "Failed to remove LMS section link", "error"),
  });

  const confirmLinkMutation = useConfirmLmsSectionLink(courseId, {
    onSuccess: () => showToast("LMS section link kept", "success"),
    onError: (error) =>
      showToast(error.message || "Failed to keep LMS section link", "error"),
  });
  const isConfirmingLink = (section) =>
    confirmLinkMutation.isPending && confirmLinkMutation.variables === section.sectionId;

  const toggleSection = (key) =>
    setSelectedIds((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]
    );

  const handleAdd = (event) => {
    event.preventDefault();
    if (!effectivePeriod || selectedIds.length === 0) return;
    addMutation.mutate({
      sectionIds: selectedIds,
      academicPeriod: effectivePeriod,
      academicPeriodName: periodName,
      syncStudents,
    });
  };

  if (!courseId) {
    return (
      <div className="mx-auto max-w-4xl p-4 md:p-8">
        <h1 className="mb-6 text-2xl font-bold text-ink">My Sections</h1>
        <EmptyState
          icon="fa-book"
          title="No course selected"
          message="Select a course from the sidebar to manage its sections."
        />
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-4xl p-4 md:p-8">
      <h1 className="mb-2 text-2xl font-bold text-ink">My Sections</h1>
      <p className="mb-6 text-muted">
        Manage the UBC sections linked to{" "}
        <span className="font-semibold text-ink">
          {course?.courseName || "this course"}
        </span>
        .
      </p>

      {/* Add sections */}
      <section className="mb-8 rounded-2xl bg-white shadow-sm">
        <div className="border-b border-gray-100 px-6 py-4">
          <h2 className="text-lg font-semibold text-ink">
            <i className="fas fa-plus mr-2 text-primary" />
            Add sections
          </h2>
        </div>
        <form onSubmit={handleAdd} className="p-6 space-y-5">
          {inferredPeriod ? (
            <div className="flex items-center gap-3 rounded-xl border border-blue-100 bg-blue-50 px-4 py-3">
              <i className="fas fa-calendar-check text-primary" />
              <p className="text-sm text-ink">
                Showing sections for{" "}
                <span className="font-semibold">{periodName}</span>
              </p>
            </div>
          ) : (
            <div>
              <label
                htmlFor="add-academic-period"
                className="mb-1.5 block text-sm font-semibold text-ink"
              >
                Academic period
              </label>
              <select
                id="add-academic-period"
                value={period}
                onChange={(event) => {
                  setPeriod(event.target.value);
                  setSelectedIds([]);
                }}
                disabled={!course}
                className="w-full max-w-sm rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm focus:border-primary focus:outline-none disabled:bg-gray-50"
              >
                <option value="">Select academic period…</option>
                {periods.map((p) => (
                  <option key={p.key} value={p.key}>
                    {p.title}
                  </option>
                ))}
              </select>
            </div>
          )}

          {effectivePeriod && (
            <div>
              <label className="mb-1.5 block text-sm font-semibold text-ink">
                Select sections to add
              </label>
              {instructorLoading ? (
                <div className="flex items-center gap-2 rounded-xl border border-gray-200 px-4 py-5 text-sm text-muted">
                  <i className="fas fa-spinner fa-spin text-primary" /> Loading sections…
                </div>
              ) : availableSections.length === 0 ? (
                <div className="rounded-xl border border-dashed border-gray-200 px-4 py-5 text-center text-sm text-muted">
                  <i className="fas fa-inbox mb-1.5 block text-2xl text-gray-300" />
                  No new sections available for this course in the selected period.
                </div>
              ) : (
                <div className="max-h-60 overflow-y-auto rounded-xl border border-gray-200">
                  {availableSections.map((s, idx) => {
                    const checked = selectedIds.includes(s.key);
                    return (
                      <label
                        key={s.key}
                        className={`flex cursor-pointer items-center gap-3 px-4 py-3 transition-colors hover:bg-gray-50 ${
                          idx !== 0 ? "border-t border-gray-100" : ""
                        } ${checked ? "bg-blue-50/60" : ""}`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleSection(s.key)}
                          className="h-4 w-4 accent-primary"
                        />
                        <span className="text-sm font-medium text-ink">{s.title}</span>
                      </label>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          <div className="flex items-center justify-between rounded-xl border border-gray-200 px-4 py-3">
            <div>
              <p className="text-sm font-medium text-ink">Sync students</p>
              <p className="text-xs text-muted">Enrol students from the selected section(s) into this course</p>
            </div>
            <button
              type="button"
              role="switch"
              aria-label="Sync students"
              aria-checked={syncStudents}
              onClick={() => setSyncStudents((v) => !v)}
              className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors focus:outline-none ${
                syncStudents ? "bg-primary" : "bg-gray-200"
              }`}
            >
              <span
                className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform ${
                  syncStudents ? "translate-x-5" : "translate-x-0"
                }`}
              />
            </button>
          </div>

          <div className="flex items-center justify-between">
            {selectedIds.length > 0 && (
              <span className="text-sm text-muted">
                <span className="font-semibold text-ink">{selectedIds.length}</span> section{selectedIds.length !== 1 ? "s" : ""} selected
              </span>
            )}
            <button
              type="submit"
              disabled={!effectivePeriod || selectedIds.length === 0 || addMutation.isPending}
              className="ml-auto inline-flex items-center gap-2 rounded-lg bg-primary px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-primary-dark disabled:opacity-50"
            >
              {addMutation.isPending ? (
                <><i className="fas fa-spinner fa-spin" /> Adding…</>
              ) : (
                <><i className="fas fa-plus" /> Add Section{selectedIds.length !== 1 ? "s" : ""}</>
              )}
            </button>
          </div>
        </form>
      </section>

      {/* Current sections */}
      <section className="overflow-hidden rounded-2xl bg-white shadow-sm">
        <h2 className="border-b border-gray-100 px-6 py-4 text-lg font-semibold text-ink">
          Linked sections
        </h2>
        {coursePending || sectionsPending ? (
          <LoadingState label="Loading sections..." />
        ) : mySections.length === 0 ? (
          <EmptyState
            icon="fa-layer-group"
            title="No sections linked"
            message="Add a UBC section above to start syncing students into this course."
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px]">
              <thead>
                <tr>
                  <th className={headClass}>Academic Period</th>
                  <th className={headClass}>Section</th>
                  {showLmsColumn ? (
                    <th className={headClass}>Connected LMS</th>
                  ) : null}
                  <th className={headClass}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {mySections.map((section) => (
                  <tr key={section.sectionId} className="hover:bg-gray-50">
                    <td className={`${cellClass} font-medium text-ink`}>
                      {prettyPeriod(section)}
                    </td>
                    <td className={cellClass}>
                      <span className="rounded-full bg-blue-50 px-2.5 py-1 text-xs font-medium text-blue-700">
                        {section.sectionNumber || section.sectionId}
                      </span>
                    </td>
                    {showLmsColumn ? (
                      <td className={cellClass}>
                        {section.lmsLink ? (
                          <div>
                            <p className="font-medium text-ink">
                              {section.lmsLink.externalCourseName}
                            </p>
                            <p className="mt-0.5 text-xs text-muted">
                              {section.lmsLink.provider === "canvas"
                                ? "Canvas"
                                : "Moodle"}{" "}
                              · {section.lmsLink.externalSectionName}
                            </p>
                            {section.lmsLink.ownerConfirmationPending ? (
                              <p className="mt-1 text-xs font-medium text-warning">
                                <i className="fas fa-triangle-exclamation" aria-hidden="true" />{" "}
                                Linked by this section's previous owner. Keep the
                                link or remove it before it is used again.
                              </p>
                            ) : null}
                            {section.lmsLink.provider === "canvas" &&
                            section.lmsLink.lastSync?.at ? (
                              <p className="mt-0.5 text-xs text-muted">
                                <time dateTime={section.lmsLink.lastSync.at}>
                                  {formatLastSynced(section.lmsLink.lastSync.at)}
                                </time>
                              </p>
                            ) : null}
                          </div>
                        ) : (
                          <span className="text-muted">Not linked</span>
                        )}
                      </td>
                    ) : null}
                    <td className={cellClass}>
                      <div className="flex flex-wrap items-center gap-2">
                        {syncModeFor(section) === "canvas" ? (
                          <button
                            type="button"
                            aria-disabled={canvasSyncBusy}
                            onClick={() => {
                              if (!canvasSyncBusy) startCanvasSync(section);
                            }}
                            className={rowButtonClass}
                          >
                            {isCanvasSyncing(section) ? (
                              <><i className="fas fa-spinner fa-spin" aria-hidden="true" /> Syncing…</>
                            ) : (
                              <><i className="fas fa-rotate" aria-hidden="true" /> Sync from Canvas</>
                            )}
                          </button>
                        ) : syncModeFor(section) === "canvas-disabled" ? (
                          <span className="text-xs text-muted">
                            {CANVAS_ROSTER_SYNC_DISABLED_NOTE}
                          </span>
                        ) : syncModeFor(section) === "academic" ? (
                          <button
                            type="button"
                            aria-disabled={isAcademicSyncing(section)}
                            onClick={() => {
                              if (!isAcademicSyncing(section)) {
                                academicSyncMutation.mutate({ sectionId: section.sectionId });
                              }
                            }}
                            className={rowButtonClass}
                          >
                            {isAcademicSyncing(section) ? (
                              <><i className="fas fa-spinner fa-spin" aria-hidden="true" /> Syncing…</>
                            ) : (
                              <><i className="fas fa-rotate" aria-hidden="true" /> Sync Students</>
                            )}
                          </button>
                        ) : null}
                        {showCanvasIntegration ? (
                          canvasStatus.connected ? (
                            canLinkCanvas ? (
                              <button
                                type="button"
                                onClick={() => setCanvasLinkTarget(section)}
                                className="inline-flex items-center gap-1.5 rounded-lg border border-primary/40 px-3 py-1.5 text-xs font-medium text-primary transition-colors hover:bg-primary/5"
                              >
                                <i className="fas fa-link" />
                                {section.lmsLink?.provider === "canvas"
                                  ? "Change Canvas Link"
                                  : section.lmsLink
                                    ? "Switch to Canvas"
                                    : "Link Canvas"}
                              </button>
                            ) : null
                          ) : (
                            <a
                              href="/settings?canvas=connect"
                              className="inline-flex items-center gap-1.5 rounded-lg border border-primary/40 px-3 py-1.5 text-xs font-medium text-primary transition-colors hover:bg-primary/5"
                            >
                              <i className="fas fa-plug" /> Connect Canvas
                            </a>
                          )
                        ) : null}
                        {showMoodleIntegration ? (
                          moodleStatus.connected ? (
                            <button
                              type="button"
                              onClick={() => setMoodleLinkTarget(section)}
                              className="inline-flex items-center gap-1.5 rounded-lg border border-primary/40 px-3 py-1.5 text-xs font-medium text-primary transition-colors hover:bg-primary/5"
                            >
                              <i className="fas fa-link" />
                              {section.lmsLink?.provider === "moodle"
                                ? "Change Moodle Link"
                                : section.lmsLink
                                  ? "Switch to Moodle"
                                  : "Link Moodle"}
                            </button>
                          ) : (
                            <a
                              href="/settings?moodle=connect"
                              className="inline-flex items-center gap-1.5 rounded-lg border border-primary/40 px-3 py-1.5 text-xs font-medium text-primary transition-colors hover:bg-primary/5"
                            >
                              <i className="fas fa-plug" /> Connect Moodle
                            </a>
                          )
                        ) : null}
                        {section.lmsLink?.ownerConfirmationPending ? (
                          <button
                            type="button"
                            aria-disabled={isConfirmingLink(section)}
                            onClick={() => {
                              if (!isConfirmingLink(section)) {
                                confirmLinkMutation.mutate(section.sectionId);
                              }
                            }}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-primary/40 px-3 py-1.5 text-xs font-medium text-primary transition-colors hover:bg-primary/5"
                          >
                            <i className="fas fa-check" aria-hidden="true" /> Keep LMS Link
                          </button>
                        ) : null}
                        {section.lmsLink ? (
                          <button
                            type="button"
                            onClick={() => setUnlinkTarget(section)}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-danger/40 px-3 py-1.5 text-xs font-medium text-danger transition-colors hover:bg-danger/5"
                          >
                            <i className="fas fa-unlink" /> Remove LMS Link
                          </button>
                        ) : null}
                        <button
                          type="button"
                          onClick={() => setRecycleTarget(section)}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-danger/40 px-3 py-1.5 text-xs font-medium text-danger transition-colors hover:bg-danger/5"
                        >
                          <i className="fas fa-recycle" /> Recycle
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <ConfirmModal
        open={!!recycleTarget}
        onClose={() => setRecycleTarget(null)}
        onConfirm={() => recycleMutation.mutate(recycleTarget.sectionId)}
        title="Recycle Section"
        message="Recycling removes this section's link from the course and its synced students. This cannot be undone. Continue?"
        confirmLabel="Recycle"
        danger
      />
      <CanvasSectionLinkModal
        open={!!canvasLinkTarget}
        onClose={() => setCanvasLinkTarget(null)}
        courseId={courseId}
        localSection={canvasLinkTarget}
        onLinked={() => {
          showToast("Canvas section linked", "success");
          setAssignmentPromptSection(canvasLinkTarget);
        }}
      />
      <LinkedSectionAssignmentsPrompt
        courseId={courseId}
        section={assignmentPromptSection}
        enabled={canvasAssignmentsEnabled(canvasStatus)}
        onClose={() => setAssignmentPromptSection(null)}
      />
      <MoodleSectionLinkModal
        open={!!moodleLinkTarget}
        onClose={() => setMoodleLinkTarget(null)}
        courseId={courseId}
        localSection={moodleLinkTarget}
        onLinked={() => showToast("Moodle group linked", "success")}
      />
      <RosterSyncConfirmModal
        open={!!syncConfirm}
        onClose={() => setSyncConfirm(null)}
        sectionLabel={
          syncConfirm
            ? syncConfirm.section.sectionNumber || syncConfirm.section.sectionId
            : ""
        }
        reason={syncConfirm?.reason}
        plan={syncConfirm?.plan}
        onConfirmDrops={(confirmDropUserIds) => {
          const { section } = syncConfirm;
          setSyncConfirm(null);
          startCanvasSync(section, { confirmDropUserIds });
        }}
        onSkipDrops={() => {
          const { section } = syncConfirm;
          setSyncConfirm(null);
          startCanvasSync(section, { skipDrops: true });
        }}
      />
      <ConfirmModal
        open={!!unlinkTarget}
        onClose={() => setUnlinkTarget(null)}
        onConfirm={() => unlinkMutation.mutate(unlinkTarget.sectionId)}
        title="Remove LMS Section Link"
        message="Remove this section's LMS link? Your personal LMS connection will remain active."
        confirmLabel="Remove link"
        danger
      />
    </div>
  );
}
