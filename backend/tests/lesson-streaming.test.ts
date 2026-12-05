import { PassThrough } from "node:stream";
import type { Response } from "express";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { serviceMocks } = vi.hoisted(() => ({
  serviceMocks: {
    getAuthorizedLessonStream: vi.fn(),
  },
}));

vi.mock("../src/services/course.service.js", () => ({
  ...serviceMocks,
  CourseAccessError: class CourseAccessError extends Error {
    constructor(message: string, public readonly statusCode: number) { super(message); }
  },
}));

import { streamLessonVideo } from "../src/controllers/course.controller.js";

function makeResponse() {
  const response = new PassThrough() as PassThrough & Response & {
    statusCode: number;
    headers: Map<string, string>;
    headersSent: boolean;
    jsonBody?: unknown;
    json: (value: unknown) => Response;
    removeHeader: (name: string) => void;
  };
  response.statusCode = 200;
  response.headers = new Map();
  response.headersSent = false;
  response.status = (code: number) => { response.statusCode = code; return response; };
  response.setHeader = (name: string, value: string | number) => { response.headers.set(name, String(value)); return response; };
  response.removeHeader = (name: string) => { response.headers.delete(name); };
  response.json = (value: unknown) => { response.jsonBody = value; return response; };

  const originalWrite = response.write.bind(response);
  response.write = ((chunk: unknown, encoding?: unknown, cb?: unknown) => {
    response.headersSent = true;
    return (originalWrite as Function)(chunk, encoding, cb);
  }) as typeof response.write;

  return response;
}

function makeRequest(range?: string) {
  return {
    params: { token: "signed-stream-token" },
    get: (header: string) => (header === "range" ? range : undefined),
  } as never;
}

function webStream(chunks: string[], delayMs = 0, onCancel?: () => void) {
  return new ReadableStream<Uint8Array>({
    async start(controller) {
      for (const chunk of chunks) {
        if (delayMs) await new Promise((resolve) => setTimeout(resolve, delayMs));
        controller.enqueue(new TextEncoder().encode(chunk));
      }
      controller.close();
    },
    cancel() {
      onCancel?.();
    },
  });
}

async function waitFor(check: () => boolean) {
  const deadline = Date.now() + 1_000;
  while (!check() && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 5));
  expect(check()).toBe(true);
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("streamLessonVideo controller", () => {
  it("streams video successfully to completion without cancelling upstream body", async () => {
    let cancelCalled = false;
    const body = webStream(["chunk1", "chunk2"], 0, () => {
      cancelCalled = true;
    });

    serviceMocks.getAuthorizedLessonStream.mockResolvedValue({
      title: "Sample Lesson",
      upstream: new Response(body, {
        status: 200,
        headers: { "content-type": "video/mp4", "content-length": "12" },
      }),
    });

    const res = makeResponse();
    const chunks: string[] = [];
    res.on("data", (c) => chunks.push(c.toString()));

    await streamLessonVideo(makeRequest(), res);
    await waitFor(() => res.writableFinished);

    expect(chunks.join("")).toBe("chunk1chunk2");
    expect(res.headers.get("Content-Type")).toBe("video/mp4");
    expect(res.headers.get("Content-Disposition")).toBe('inline; filename="Sample Lesson.mp4"');
    expect(res.headers.get("Access-Control-Expose-Headers")).toBe("Content-Range, Content-Length, Accept-Ranges");
    expect(cancelCalled).toBe(false);
  });

  it("normalizes codec-suffixed video/mp4 upstream Content-Type and handles HTTP 206 Range", async () => {
    const body = webStream(["partial-bytes"]);
    serviceMocks.getAuthorizedLessonStream.mockResolvedValue({
      title: "Introduction to UI/UX",
      upstream: new Response(body, {
        status: 206,
        headers: {
          "content-type": "video/mp4;codecs=avc1",
          "content-length": "13",
          "content-range": "bytes 0-12/9763377",
          "accept-ranges": "bytes",
        },
      }),
    });

    const res = makeResponse();
    const chunks: string[] = [];
    res.on("data", (c) => chunks.push(c.toString()));

    await streamLessonVideo(makeRequest("bytes=0-12"), res);
    await waitFor(() => res.writableFinished);

    expect(chunks.join("")).toBe("partial-bytes");
    expect(res.statusCode).toBe(206);
    expect(res.headers.get("Content-Type")).toBe("video/mp4");
    expect(res.headers.get("Content-Range")).toBe("bytes 0-12/9763377");
    expect(res.headers.get("Content-Length")).toBe("13");
    expect(res.headers.get("Accept-Ranges")).toBe("bytes");
    expect(res.headers.get("Access-Control-Expose-Headers")).toBe("Content-Range, Content-Length, Accept-Ranges");
  });

  it("returns 400 when stream token is missing", async () => {
    const res = makeResponse();
    await streamLessonVideo({ params: {} } as never, res);
    expect(res.statusCode).toBe(400);
    expect(res.jsonBody).toEqual({ success: false, message: "Video access token is required." });
  });

  it("handles upstream stream error before headers sent by returning 502 JSON", async () => {
    let cancelCalled = false;
    const brokenStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.error(new Error("upstream socket failure"));
      },
      cancel() {
        cancelCalled = true;
      },
    });

    serviceMocks.getAuthorizedLessonStream.mockResolvedValue({
      title: "Broken Lesson",
      upstream: new Response(brokenStream, {
        status: 200,
        headers: { "content-type": "video/mp4" },
      }),
    });

    const res = makeResponse();
    await streamLessonVideo(makeRequest(), res);
    await waitFor(() => res.statusCode === 502);

    expect(res.statusCode).toBe(502);
    expect(res.jsonBody).toEqual({ success: false, message: "Video stream failed." });
    expect(res.headers.has("Content-Disposition")).toBe(false);
  });

  it("destroys response safely on mid-stream upstream error after headers sent", async () => {
    const midStreamBroken = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("initial bytes"));
        setTimeout(() => {
          controller.error(new DOMException("The operation was aborted due to timeout", "TimeoutError"));
        }, 10);
      },
    });

    serviceMocks.getAuthorizedLessonStream.mockResolvedValue({
      title: "Mid-stream Error Lesson",
      upstream: new Response(midStreamBroken, {
        status: 200,
        headers: { "content-type": "video/mp4" },
      }),
    });

    const res = makeResponse();
    res.on("data", () => {
      // First chunk received, headersSent is now true
    });

    await streamLessonVideo(makeRequest(), res);
    await waitFor(() => res.destroyed);

    expect(res.destroyed).toBe(true);
    expect(res.headersSent).toBe(true);
  });

  it("detects premature client disconnect and cancels upstream web stream immediately", async () => {
    let cancelCalled = false;
    const slowStream = webStream(["part1", "part2", "part3"], 50, () => {
      cancelCalled = true;
    });

    serviceMocks.getAuthorizedLessonStream.mockResolvedValue({
      title: "Disconnect Lesson",
      upstream: new Response(slowStream, {
        status: 200,
        headers: { "content-type": "video/mp4" },
      }),
    });

    const res = makeResponse();
    res.once("data", () => {
      // Client disconnects before finish (simulating browser refresh)
      res.destroy();
    });

    await streamLessonVideo(makeRequest(), res);
    await waitFor(() => cancelCalled);

    expect(cancelCalled).toBe(true);
    expect(res.writableFinished).toBe(false);
  });

  it("prevents double cleanup when close and error events race", async () => {
    let cancelCallCount = 0;
    const raceStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("race data"));
        setTimeout(() => {
          controller.error(new Error("upstream dropped"));
        }, 5);
      },
      cancel() {
        cancelCallCount++;
      },
    });

    serviceMocks.getAuthorizedLessonStream.mockResolvedValue({
      title: "Race Lesson",
      upstream: new Response(raceStream, {
        status: 200,
        headers: { "content-type": "video/mp4" },
      }),
    });

    const res = makeResponse();
    res.once("data", () => {
      // Simulate client disconnect right as error arrives
      res.destroy();
    });

    await streamLessonVideo(makeRequest(), res);
    await waitFor(() => cancelCallCount > 0);

    expect(cancelCallCount).toBe(1);
  });

  it("forwards 416 Range Not Satisfiable headers for out-of-range seeks", async () => {
    serviceMocks.getAuthorizedLessonStream.mockResolvedValue({
      title: "Sample Lesson",
      upstream: {
        status: 416,
        ok: false,
        headers: new Headers({
          "content-type": "video/mp4",
          "content-length": "0",
          "content-range": "bytes */5000",
          "accept-ranges": "bytes",
        }),
        body: new ReadableStream({
          start(controller) {
            controller.close();
          },
        }),
      },
    });

    const res = makeResponse();
    await streamLessonVideo(makeRequest("bytes=999999-"), res);
    await waitFor(() => res.writableFinished);

    expect(res.statusCode).toBe(416);
    expect(res.headers.get("Content-Range")).toBe("bytes */5000");
  });
});
