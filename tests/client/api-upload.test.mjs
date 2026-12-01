import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";
import { ApiError, api } from "../../client/src/lib/api.js";

// Minimal stand-in for XMLHttpRequest: records what was sent and lets each
// test drive upload progress and the response by hand.
class FakeXhr {
  static last = null;
  constructor() {
    this.upload = {};
    this.headers = {};
    FakeXhr.last = this;
  }
  open(method, path) {
    this.method = method;
    this.path = path;
  }
  send(body) {
    this.body = body;
  }
  abort() {
    this.onabort?.();
  }
  getResponseHeader(name) {
    return this.headers[name.toLowerCase()] ?? null;
  }
  respond(status, body, contentType = "application/json") {
    this.status = status;
    this.headers["content-type"] = contentType;
    this.responseText = typeof body === "string" ? body : JSON.stringify(body);
    this.onload();
  }
}

beforeEach(() => {
  globalThis.XMLHttpRequest = FakeXhr;
  globalThis.window = { location: { pathname: "/course-materials", href: "/course-materials" } };
});

afterEach(() => {
  delete globalThis.XMLHttpRequest;
  delete globalThis.window;
});

describe("api.upload", () => {
  it("posts the form and resolves with the parsed JSON", async () => {
    const promise = api.upload("/api/material/upload", "FORM");
    const xhr = FakeXhr.last;
    expect(xhr.method).toBe("POST");
    expect(xhr.path).toBe("/api/material/upload");
    expect(xhr.body).toBe("FORM");
    xhr.respond(200, { success: true });
    await expect(promise).resolves.toEqual({ success: true });
  });

  it("reports upload progress as a percentage, then 100% once the last byte is sent", async () => {
    const seen = [];
    const promise = api.upload("/x", "FORM", { onUploadProgress: ({ percent }) => seen.push(percent) });
    const xhr = FakeXhr.last;
    xhr.upload.onprogress({ lengthComputable: true, loaded: 25, total: 100 });
    xhr.upload.onprogress({ lengthComputable: false, loaded: 30, total: 0 });
    xhr.upload.onprogress({ lengthComputable: true, loaded: 80, total: 100 });
    xhr.upload.onload({ total: 100 });
    xhr.respond(200, { success: true });
    await promise;
    expect(seen).toEqual([25, 80, 100]);
  });

  it("rejects with an ApiError carrying the server's message", async () => {
    const promise = api.upload("/x", "FORM");
    FakeXhr.last.respond(400, { error: "Unsupported file type" });
    await expect(promise).rejects.toMatchObject({
      name: "ApiError",
      status: 400,
      message: "Unsupported file type",
    });
  });

  it("sends an expired session back to the landing page, like api.post", async () => {
    const promise = api.upload("/x", "FORM");
    FakeXhr.last.respond(401, { error: "nope" });
    await expect(promise).rejects.toBeInstanceOf(ApiError);
    expect(globalThis.window.location.href).toBe("/");
  });

  it("rejects on a network failure", async () => {
    const promise = api.upload("/x", "FORM");
    FakeXhr.last.onerror();
    await expect(promise).rejects.toMatchObject({ status: 0 });
  });
});
