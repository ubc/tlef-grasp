// Thin fetch wrapper for all GRASP API call
// Throws an ApiError on non-2xx responses; callers get parsed JSON back.

export class ApiError extends Error {
  constructor(message, status, body) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.body = body;
  }
}

// JSON when the server says so (null if it does not parse), text otherwise.
function parseBody(contentType, text) {
  if ((contentType || "").includes("application/json")) {
    try {
      return JSON.parse(text);
    } catch {
      return null;
    }
  }
  return text ?? null;
}

// One place that turns a finished response into data or an ApiError, shared
// by fetch requests and XHR uploads so both behave identically.
function settle(status, data) {
  if (status === 401) {
    // Session expired — send the user back to the landing page to log in again
    if (window.location.pathname !== "/") {
      window.location.href = "/";
    }
    throw new ApiError("Not authenticated", 401, null);
  }

  if (status < 200 || status >= 300) {
    const message =
      (data && (data.error || data.message)) || `Request failed with status ${status}`;
    throw new ApiError(message, status, data);
  }

  return data;
}

async function request(path, { method = "GET", body, headers, ...rest } = {}) {
  const options = { method, headers: { ...headers }, ...rest };

  if (body !== undefined) {
    if (body instanceof FormData) {
      options.body = body;
    } else {
      options.headers["Content-Type"] = "application/json";
      options.body = JSON.stringify(body);
    }
  }

  const response = await fetch(path, options);
  const text = await response.text().catch(() => null);
  return settle(response.status, parseBody(response.headers.get("content-type"), text));
}

/**
 * POST a FormData body and report how much of it has been sent.
 *
 * fetch() cannot observe upload progress, so this one call uses
 * XMLHttpRequest. Responses are handled exactly like api.post.
 *
 * @param {string} path
 * @param {FormData} formData
 * @param {{ onUploadProgress?: (progress: { loaded: number, total: number,
 *   percent: number }) => void, signal?: AbortSignal }} [options]
 *   `onUploadProgress` fires as bytes go out, and once more at 100% when the
 *   last byte is sent — from then on the server is working on it.
 */
function upload(path, formData, { onUploadProgress, signal } = {}) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", path);
    xhr.withCredentials = true;

    const report = (loaded, total) => {
      if (!onUploadProgress || !total) return;
      onUploadProgress({ loaded, total, percent: Math.min(100, Math.round((loaded / total) * 100)) });
    };
    if (xhr.upload) {
      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable) report(event.loaded, event.total);
      };
      xhr.upload.onload = (event) => report(event.total || 1, event.total || 1);
    }

    xhr.onload = () => {
      try {
        const data = parseBody(xhr.getResponseHeader("content-type"), xhr.responseText);
        resolve(settle(xhr.status, data));
      } catch (error) {
        reject(error);
      }
    };
    xhr.onerror = () => reject(new ApiError("Network error while uploading", 0, null));
    xhr.onabort = () => reject(new ApiError("Upload cancelled", 0, null));

    if (signal) {
      if (signal.aborted) {
        xhr.abort();
        return;
      }
      signal.addEventListener("abort", () => xhr.abort(), { once: true });
    }

    xhr.send(formData);
  });
}

export const api = {
  get: (path, options) => request(path, options),
  post: (path, body, options) => request(path, { ...options, method: "POST", body }),
  put: (path, body, options) => request(path, { ...options, method: "PUT", body }),
  patch: (path, body, options) => request(path, { ...options, method: "PATCH", body }),
  delete: (path, options) => request(path, { ...options, method: "DELETE" }),
  upload,
};
