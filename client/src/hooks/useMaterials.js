import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api";
import { queryKeys } from "../lib/queryKeys";
import { runOneAtATime } from "../lib/batchRunner";
import { ITEM_STATUS } from "../lib/progress";

export function useCourseMaterials(courseId) {
  const query = useQuery({
    queryKey: queryKeys.materials(courseId),
    queryFn: () => api.get(`/api/material/course/${courseId}`),
    enabled: !!courseId,
  });

  return { ...query, materials: query.data?.materials || [] };
}

export function useInvalidateMaterials(courseId) {
  const queryClient = useQueryClient();
  return () =>
    queryClient.invalidateQueries({ queryKey: queryKeys.materials(courseId) });
}

// Upload document files one at a time (each one is parsed, its images
// described and indexed on the server before the next starts). Takes items
// from toUploadItems; onProgress(id, { status, percent?, message? }) reports
// each file from upload through processing. Resolves with
// { uploaded, errors } so the caller can report per-file failures.
export function useUploadMaterials(courseId, options) {
  const invalidate = useInvalidateMaterials(courseId);
  return useMutation({
    mutationFn: async ({ items, onProgress }) => {
      const { succeeded, errors } = await runOneAtATime(items, {
        onProgress,
        activeStatus: ITEM_STATUS.UPLOADING,
        fallbackMessage: "Upload failed",
        run: async ({ file, name }, report) => {
          const formData = new FormData();
          formData.append("file", file);
          formData.append("courseId", courseId);
          formData.append("sourceId", `${courseId}-${Date.now()}-${Math.random()}`);
          formData.append("documentTitle", name);

          let processing = false;
          const data = await api.upload("/api/material/upload", formData, {
            onUploadProgress: ({ percent }) => {
              if (processing) return;
              // Every byte sent: the server is now parsing the file, which
              // for a large PDF is most of the wait.
              if (percent >= 100) {
                processing = true;
                report({ status: ITEM_STATUS.PROCESSING });
              } else {
                report({ percent });
              }
            },
          });
          if (!data?.success) throw new Error("Failed to process file on server");
        },
      });
      return { uploaded: succeeded.length, errors };
    },
    ...options,
    onSuccess: (...args) => {
      invalidate();
      options?.onSuccess?.(...args);
    },
  });
}

// Add pasted text: first into the RAG knowledge base, then the material record.
export function useAddTextMaterial(course, options) {
  const courseId = course?.id;
  const invalidate = useInvalidateMaterials(courseId);
  return useMutation({
    mutationFn: async ({ documentTitle, textContent }) => {
      const sourceId = `${courseId}-${Date.now()}-${Math.random()}`;
      await api.post("/api/rag-llm/add-document", {
        content: textContent,
        metadata: {
          source: "",
          type: "text",
          course: course.name,
          courseId,
          sourceId,
          documentTitle,
        },
        courseId,
      });
      return api.post("/api/material/save", {
        sourceId,
        courseId,
        materialData: {
          fileType: "text/plain",
          fileSize: new Blob([textContent]).size,
          fileContent: textContent,
          documentTitle,
        },
      });
    },
    ...options,
    onSuccess: (...args) => {
      invalidate();
      options?.onSuccess?.(...args);
    },
  });
}

export function useAddLinkMaterial(course, options) {
  const courseId = course?.id;
  const invalidate = useInvalidateMaterials(courseId);
  return useMutation({
    mutationFn: async ({ documentTitle, url }) => {
      const sourceId = `${courseId}-${Date.now()}-${Math.random()}`;
      const fetchData = await api.post("/api/material/fetch-url-content", { url });
      if (!fetchData.success || !fetchData.content) {
        throw new Error("No content retrieved from URL");
      }

      const title = documentTitle || fetchData.title || url;
      await api.post("/api/rag-llm/add-document", {
        content: fetchData.content,
        metadata: {
          source: url,
          type: "url",
          course: course.name,
          courseId,
          sourceId,
          documentTitle: title,
        },
        courseId,
      });
      return api.post("/api/material/save", {
        sourceId,
        courseId,
        materialData: {
          fileType: "link",
          fileSize: new Blob([fetchData.content]).size,
          fileContent: url,
          documentTitle: title,
        },
      });
    },
    ...options,
    onSuccess: (...args) => {
      invalidate();
      options?.onSuccess?.(...args);
    },
  });
}

export function useUpdateMaterial(courseId, options) {
  const invalidate = useInvalidateMaterials(courseId);
  return useMutation({
    mutationFn: (payload) => api.post("/api/material/update", payload),
    ...options,
    onSuccess: (...args) => {
      invalidate();
      options?.onSuccess?.(...args);
    },
  });
}

// Re-download a link material's content and re-index it.
export function useRefetchLinkMaterial(courseId, options) {
  const invalidate = useInvalidateMaterials(courseId);
  return useMutation({
    mutationFn: async (material) => {
      const fetchData = await api.post("/api/material/fetch-url-content", {
        url: material.fileContent,
      });
      if (!fetchData.success || !fetchData.content) {
        throw new Error("No content retrieved from URL");
      }
      const data = await api.post("/api/material/refetch", {
        sourceId: material.sourceId,
        courseId: material.courseId || courseId,
        url: material.fileContent,
        content: fetchData.content,
      });
      if (!data.success) {
        throw new Error(data.error || "Failed to refetch material");
      }
      return data;
    },
    ...options,
    onSuccess: (...args) => {
      invalidate();
      options?.onSuccess?.(...args);
    },
  });
}

// Remove a material from the RAG index first, then delete the record.
export function useDeleteMaterial(courseId, options) {
  const invalidate = useInvalidateMaterials(courseId);
  return useMutation({
    mutationFn: async (material) => {
      const ragData = await api.delete(
        `/api/rag-llm/delete-document/${material.sourceId}`
      );
      if (!ragData.success) {
        throw new Error("Failed to delete material from RAG");
      }
      const dbData = await api.delete(`/api/material/delete/${material.sourceId}`);
      if (!dbData.success) {
        throw new Error("Failed to delete material from database");
      }
      return dbData;
    },
    ...options,
    onSuccess: (...args) => {
      invalidate();
      options?.onSuccess?.(...args);
    },
  });
}

export function useMaterialOutline(sourceId, enabled) {
  const query = useQuery({
    queryKey: queryKeys.materialOutline(sourceId),
    queryFn: () => api.get(`/api/material/${sourceId}/outline`),
    enabled: !!sourceId && !!enabled,
    retry: false, // a 404 means "no outline yet", not a transient failure
  });
  return { ...query, outlineData: query.data || null };
}

export function useGenerateOutline(courseId, options) {
  const queryClient = useQueryClient();
  const invalidateMaterials = useInvalidateMaterials(courseId);
  return useMutation({
    mutationFn: (sourceId) => api.post(`/api/material/${sourceId}/outline`, {}),
    onSuccess: (data, sourceId) => {
      queryClient.setQueryData(queryKeys.materialOutline(sourceId), data);
      invalidateMaterials();
      options?.onSuccess?.(data, sourceId);
    },
    onError: options?.onError,
  });
}

