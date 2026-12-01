import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError } from "../lib/api";
import { lmsRequest, parseLmsResponse } from "../lib/lmsApi";
import { runOneAtATime } from "../lib/batchRunner";
import { queryKeys } from "../lib/queryKeys";

// Each instructor connects their own Panopto account (server: routes/panopto.js)
// and imports a video's captions into Course Materials.

// A 409 with connected:false means this user has no usable Panopto sign-in:
// flip the cached status so every Panopto control offers "Connect Panopto".
function markPanoptoDisconnected(queryClient, error) {
  if (error?.body?.connected !== false) return;
  queryClient.setQueryData(queryKeys.panoptoStatus, (current) => ({
    ...current,
    configured: true,
    connected: false,
  }));
}

export function usePanoptoStatus() {
  const query = useQuery({
    queryKey: queryKeys.panoptoStatus,
    queryFn: async () => {
      const response = await fetch("/api/panopto/status");
      const data = await parseLmsResponse(response);
      // Not configured on this deployment: an expected answer that hides
      // Panopto, not an error.
      if (response.status === 404 && data?.configured === false) {
        return { configured: false, connected: false };
      }
      if (response.status === 401) {
        if (window.location.pathname !== "/") window.location.href = "/";
        throw new ApiError("Not authenticated", 401, data);
      }
      if (!response.ok) {
        throw new ApiError(
          data?.error || `Panopto status failed with status ${response.status}`,
          response.status,
          data
        );
      }
      return data;
    },
    retry: false,
  });

  return {
    ...query,
    configured: query.data?.configured === true,
    connected: query.data?.connected === true,
    host: query.data?.host || "",
    // Learning objectives from transcripts (PANOPTO_OBJECTIVES_ENABLED).
    objectives: query.data?.objectives === true,
  };
}

export function useDisconnectPanopto(options) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => lmsRequest("/api/panopto/auth/disconnect", { method: "POST" }),
    ...options,
    onSuccess: (...args) => {
      queryClient.setQueryData(queryKeys.panoptoStatus, (current) => ({
        ...current,
        configured: true,
        connected: false,
      }));
      queryClient.removeQueries({ queryKey: ["panopto", "folders"] });
      queryClient.removeQueries({ queryKey: ["panopto", "folder-sessions"] });
      options?.onSuccess?.(...args);
    },
  });
}

// The Panopto folders this user creates videos in.
export function usePanoptoFolders({ enabled = true } = {}) {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: queryKeys.panoptoFolders,
    queryFn: async () => {
      try {
        return await lmsRequest("/api/panopto/folders");
      } catch (error) {
        markPanoptoDisconnected(queryClient, error);
        throw error;
      }
    },
    enabled,
    retry: false,
  });
  return { ...query, folders: query.data?.folders || [] };
}

const materialsBase = (courseId) =>
  `/api/panopto/courses/${encodeURIComponent(courseId)}/materials`;

// One folder's videos, newest first, each marked when already imported here.
export function usePanoptoFolderSessions(courseId, folderId) {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: queryKeys.panoptoFolderSessions(courseId, folderId),
    queryFn: async () => {
      try {
        return await lmsRequest(
          `${materialsBase(courseId)}/folders/${encodeURIComponent(folderId)}/sessions`
        );
      } catch (error) {
        markPanoptoDisconnected(queryClient, error);
        throw error;
      }
    },
    enabled: !!courseId && !!folderId,
    retry: false,
    // Panopto is the source of truth: re-read whenever the picker opens.
    staleTime: 0,
    gcTime: 0,
  });
  return { ...query, sessions: query.data?.sessions || [] };
}

// Import the picked videos one at a time (each is indexed and outlined on the
// server, like an upload). One failing does not stop the others, except when
// the Panopto connection is gone: then every later one would fail the same way.
// Resolves with { imported: [{ id, name, material }], errors: [{ id, name, message }] };
// onProgress(sessionId, { status, message? }) reports each video as it goes.
export function useImportPanoptoSessions(courseId, options) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ sessions, onProgress }) => {
      const { succeeded, errors } = await runOneAtATime(sessions, {
        onProgress,
        fallbackMessage: "Import failed",
        run: async (session) => {
          const data = await lmsRequest(
            `${materialsBase(courseId)}/sessions/${encodeURIComponent(session.id)}/import`,
            { method: "POST" }
          );
          return { material: data?.material || null };
        },
        onError: (error) => {
          // Imported by someone else in the meantime: it is in the course,
          // which is what was asked for.
          if (error.body?.code === "already-imported") {
            return { recovered: { material: error.body?.material || null } };
          }
          if (error.body?.connected === false) {
            markPanoptoDisconnected(queryClient, error);
            return { halt: true };
          }
          return undefined;
        },
      });
      return { imported: succeeded, errors };
    },
    ...options,
    onSuccess: (data, variables, ...rest) => {
      if (data.imported.length > 0) {
        queryClient.invalidateQueries({ queryKey: queryKeys.materials(courseId) });
      }
      queryClient.invalidateQueries({ queryKey: ["panopto", "folder-sessions", courseId] });
      options?.onSuccess?.(data, variables, ...rest);
    },
  });
}
