import { useState } from "react";
import { RunProgress } from "../../components/ui/progress";
import { useToast } from "../../components/ui/Toast";
import DeleteScopeModal from "../../components/DeleteScopeModal";
import { useCoursePermissions } from "../../hooks/useCoursePermissions";
import { useDeleteQuestion } from "../../hooks/useQuestions";
import QuestionCard from "./QuestionCard";

export default function QuestionsStep({
  questionGroups,
  setQuestionGroups,
  generating,
  generationProgress,
  generationError,
  onRegenerateAll,
  onRetry,
  courseId,
}) {
  const showToast = useToast();
  const { can } = useCoursePermissions();
  // The question whose delete confirmation is open, or null.
  const [deleteTarget, setDeleteTarget] = useState(null);
  // Sets the starting state of every card's objective/Bloom disclosure, so
  // checking alignment across a whole batch is one click instead of one per
  // card. Off by default (#102).
  const [showDetails, setShowDetails] = useState(false);

  const updateQuestion = (questionId, updates) => {
    setQuestionGroups((prev) =>
      prev.map((group) => ({
        ...group,
        los: group.los.map((lo) => ({
          ...lo,
          questions: lo.questions.map((q) =>
            q.id === questionId ? { ...q, ...updates } : q
          ),
        })),
      }))
    );
  };

  const deleteQuestion = (question) => setDeleteTarget(question);

  const removeFromPage = (questionId) => {
    setQuestionGroups((prev) =>
      prev
        .map((group) => ({
          ...group,
          los: group.los
            .map((lo) => ({
              ...lo,
              questions: lo.questions.filter(
                (q) => q.id !== questionId && q._id !== questionId
              ),
            }))
            .filter((lo) => lo.questions.length > 0),
        }))
        .filter((group) => group.los.length > 0)
    );
  };

  const deleteQuestionMutation = useDeleteQuestion(courseId);

  // Deletes from the bank first; the page copy goes only once that succeeds.
  const deleteFromBank = (question) => {
    deleteQuestionMutation.mutate(question._id, {
      onSuccess: () => {
        removeFromPage(question.id);
        setDeleteTarget(null);
        showToast("Deleted 1 question from the Question Bank", "success");
      },
      onError: (error) => {
        setDeleteTarget(null);
        showToast(error.message || "Failed to delete question", "error");
      },
    });
  };

  if (generating) {
    return (
      <div className="rounded-2xl bg-white px-6 py-16 shadow-sm">
        <RunProgress
          active
          label="Generating questions"
          completed={generationProgress?.completed ?? 0}
          total={generationProgress?.total}
          unit="questions"
          hint="Includes automatic quality review and fixes. Questions arrive in batches, one learning objective at a time."
          className="mx-auto max-w-xl"
        />
      </div>
    );
  }

  if (generationError) {
    return (
      <div className="rounded-2xl border border-red-200 bg-red-50 p-10 text-center">
        <div className="mb-3 text-xl font-semibold text-red-600">
          ⚠️ Question Generation Unavailable
        </div>
        <p className="mb-2 text-ink">
          {generationError ||
            "There is currently a problem with the question generation service."}
        </p>
        <p className="mb-6 text-sm text-muted">
          Please check that all required services are running and try again later.
        </p>
        <button
          type="button"
          onClick={onRetry}
          className="rounded-lg bg-red-600 px-6 py-3 text-sm font-medium text-white transition-colors hover:bg-red-700"
        >
          Try Again
        </button>
      </div>
    );
  }

  if (questionGroups.length === 0) {
    return (
      <div className="rounded-2xl bg-white py-16 text-center shadow-sm">
        <i className="fas fa-search mb-4 text-4xl text-gray-300" />
        <h3 className="text-lg font-semibold text-ink">No questions found</h3>
        <p className="mt-1 text-muted">Try adjusting your filters or search terms.</p>
      </div>
    );
  }

  return (
    <div>
      <div className="mb-5 flex flex-wrap items-center justify-end gap-3">
        <button
          type="button"
          onClick={() => setShowDetails((prev) => !prev)}
          aria-pressed={showDetails}
          className="inline-flex items-center gap-2 rounded-lg border border-gray-300 bg-white px-4 py-2 font-medium text-ink transition-colors hover:bg-gray-50"
        >
          <i className={`fas ${showDetails ? "fa-eye-slash" : "fa-eye"}`} />
          {showDetails ? "Hide objectives" : "Show objectives"}
        </button>
        <button
          type="button"
          onClick={onRegenerateAll}
          className="inline-flex items-center gap-2 rounded-lg border border-gray-300 bg-white px-4 py-2 font-medium text-ink transition-colors hover:bg-gray-50"
        >
          <i className="fas fa-sync-alt" /> Regenerate All
        </button>
      </div>

      <div className="space-y-6">
        {questionGroups.map((group) => (
          <div key={group.id} className="overflow-hidden rounded-2xl bg-white shadow-sm">
            <button
              type="button"
              onClick={() =>
                setQuestionGroups((prev) =>
                  prev.map((g) =>
                    g.id === group.id ? { ...g, isOpen: !g.isOpen } : g
                  )
                )
              }
              className="flex w-full items-center justify-between gap-3 px-6 py-4 text-left"
            >
              <h3 className="font-semibold text-ink">{group.title}</h3>
              <span className="flex items-center gap-2 text-sm text-muted">
                {group.isOpen ? "Collapse" : "Expand"}
                <i
                  className={`fas fa-chevron-down transition-transform ${
                    group.isOpen ? "" : "-rotate-90"
                  }`}
                />
              </span>
            </button>

            {group.isOpen && (
              <div className="space-y-6 border-t border-gray-100 p-6">
                {group.los.map((lo) => (
                  <div key={lo.id}>
                    <div className="mb-3 flex flex-wrap items-center gap-4">
                      <h4 className="font-semibold text-ink">{lo.code}</h4>
                      <span className="text-sm text-muted">
                        Generated: {lo.generated}
                      </span>
                      <span className="text-sm text-muted">Min: {lo.min}</span>
                    </div>
                    <div className="space-y-4">
                      {lo.questions.map((question) => (
                        <QuestionCard
                          key={question.id}
                          question={question}
                          onChange={(updates) => updateQuestion(question.id, updates)}
                          onDelete={() => deleteQuestion(question)}
                          detailsOpen={showDetails}
                          canApprove={can("approveQuestions")}
                        />
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        ))}
      </div>

      {/* A question added to the bank (one with a database _id) gets both
          options; a never-saved draft gets the same modal with nothing to
          delete in the bank, so it reads as the plain confirm it is. */}
      <DeleteScopeModal
        open={deleteTarget !== null}
        noun="question"
        existsInDb={!!deleteTarget?._id}
        canDeleteFromDb={can("deleteQuestions")}
        isDeleting={deleteQuestionMutation.isPending}
        onClose={() => setDeleteTarget(null)}
        onRemoveFromPage={() => {
          removeFromPage(deleteTarget.id);
          setDeleteTarget(null);
        }}
        onDeleteFromDb={() => deleteFromBank(deleteTarget)}
      />
    </div>
  );
}
