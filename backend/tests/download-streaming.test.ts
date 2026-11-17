import { PassThrough } from "node:stream";
import type { Response } from "express";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { serviceMocks } = vi.hoisted(() => ({
  serviceMocks: {
    getAuthorizedDownload: vi.fn(),
    getDownloadHistory: vi.fn(),
    getDownloadUsage: vi.fn(),
    markDownloadCompleted: vi.fn(),
    markDownloadFailed: vi.fn(),
    markDownloadStreaming: vi.fn(),
    recordLessonDownload: vi.fn(),
  },
}));

vi.mock("../src/services/download.service.js", () => ({
  ...serviceMocks,
  DownloadLimitError: class DownloadLimitError extends Error {
    constructor(message: string, public readonly statusCode: number) { super(message); }
  },
}));

import { streamAuthorizedDownload } from "../src/controllers/download.controller.js";

function makeResponse() {
  const response = new PassThrough() as PassThrough & Response & {
    statusCode: number;
    headers: Map<string, string>;
    jsonBody?: unknown;
    json: (value: unknown) => Response;
  };
  response.statusCode = 200;
  response.headers = new Map();
  response.status = (code: number) => { response.statusCode = code; return response; };
  response.setHeader = (name: string, value: string | number) => { response.headers.set(name, String(value)); return response; };
  response.json = (value: unknown) => { response.jsonBody = value; return response; };
  return response;
}

function makeRequest(range?: string) {
  return { params: { token: "signed-token" }, get: (header: string) => header === "range" ? range : undefined } as never;
}

function webStream(chunks: string[], delayMs = 0) {
  return new ReadableStream<Uint8Array>({
    async start(controller) {
      for (const chunk of chunks) {
        if (delayMs) await new Promise((resolve) => setTimeout(resolve, delayMs));
        controller.enqueue(new TextEncoder().encode(chunk));
      }
      controller.close();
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
  serviceMocks.markDownloadCompleted.mockResolvedValue(undefined);
  serviceMocks.markDownloadFailed.mockResolvedValue(undefined);
  serviceMocks.markDownloadStreaming.mockResolvedValue(undefined);
  serviceMocks.getAuthorizedDownload.mockImplementation(async () => ({
    downloadId: "download-1",
    title: "Sample video",
    upstream: new Response(webStream(["video bytes"]), {
      status: 200,
      headers: { "content-type": "video/mp4", "content-length": "11" },
    }),
  }));
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("streamAuthorizedDownload", () => {
  it("marks a download complete only after a successful response finish", async () => {
    const res = makeResponse();
    const chunks: string[] = [];
    res.on("data", (chunk) => chunks.push(chunk.toString()));
    await streamAuthorizedDownload(makeRequest() as never, res);
    await waitFor(() => res.writableFinished);
    await waitFor(() => serviceMocks.markDownloadCompleted.mock.calls.length === 1);

    expect(chunks.join("")).toBe("video bytes");
    expect(serviceMocks.markDownloadStreaming).toHaveBeenCalledWith("download-1");
    expect(serviceMocks.markDownloadFailed).not.toHaveBeenCalled();
    expect(serviceMocks.markDownloadCompleted).toHaveBeenCalledWith("download-1", undefined);
  });

  it("marks a client disconnect as failed and never complete", async () => {
    serviceMocks.getAuthorizedDownload.mockImplementation(async () => ({
      downloadId: "download-1", title: "Sample video",
      upstream: new Response(webStream(["first", "second"], 30), {
        status: 200, headers: { "content-type": "video/mp4", "content-length": "11" },
      }),
    }));
    const res = makeResponse();
    res.once("data", () => res.destroy());
    await streamAuthorizedDownload(makeRequest() as never, res);
    await waitFor(() => serviceMocks.markDownloadFailed.mock.calls.length === 1);

    expect(serviceMocks.markDownloadFailed).toHaveBeenCalledWith("download-1");
    expect(serviceMocks.markDownloadCompleted).not.toHaveBeenCalled();
  });

  it("marks an upstream stream error as failed", async () => {
    const brokenStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("partial"));
        controller.error(new Error("source failed"));
      },
    });
    serviceMocks.getAuthorizedDownload.mockResolvedValue({
      downloadId: "download-1", title: "Sample video",
      upstream: new Response(brokenStream, { status: 200, headers: { "content-type": "video/mp4" } }),
    });
    const res = makeResponse();
    await streamAuthorizedDownload(makeRequest() as never, res);
    await waitFor(() => serviceMocks.markDownloadFailed.mock.calls.length === 1);

    expect(serviceMocks.markDownloadCompleted).not.toHaveBeenCalled();
  });

  it("marks a 206 response complete only when the range contains the entire file", async () => {
    serviceMocks.getAuthorizedDownload.mockResolvedValue({
      downloadId: "download-1", title: "Sample video",
      upstream: new Response(webStream(["video bytes"]), {
        status: 206,
        headers: {
          "content-type": "video/mp4",
          "content-length": "11",
          "content-range": "bytes 0-10/11",
        },
      }),
    });
    const res = makeResponse();
    await streamAuthorizedDownload(makeRequest("bytes=0-10") as never, res);
    await waitFor(() => res.writableFinished);
    await waitFor(() => serviceMocks.markDownloadCompleted.mock.calls.length === 1);

    expect(serviceMocks.markDownloadCompleted).toHaveBeenCalledWith("download-1", undefined);
  });

  it("forwards repeated Range requests to the same authorized download record", async () => {
    const token = "signed-token";
    serviceMocks.getAuthorizedDownload.mockImplementation(async (_token, range) => {
      const start = range === "bytes=0-4" ? 0 : 5;
      const end = range === "bytes=0-4" ? 4 : 10;
      return {
        downloadId: "download-1",
        title: "Sample video",
        upstream: new Response(webStream([start === 0 ? "first" : "second"]), {
          status: 206,
          headers: {
            "content-type": "video/mp4",
            "content-length": String(end - start + 1),
            "content-range": `bytes ${start}-${end}/11`,
          },
        }),
      };
    });
    for (const range of ["bytes=0-4", "bytes=5-10"]) {
      const res = makeResponse();
      await streamAuthorizedDownload(makeRequest(range) as never, res);
      await waitFor(() => res.writableFinished);
    }

    expect(serviceMocks.getAuthorizedDownload).toHaveBeenNthCalledWith(1, token, "bytes=0-4");
    expect(serviceMocks.getAuthorizedDownload).toHaveBeenNthCalledWith(2, token, "bytes=5-10");
    expect(serviceMocks.markDownloadStreaming).toHaveBeenCalledTimes(2);
    expect(serviceMocks.markDownloadStreaming.mock.calls).toEqual([["download-1"], ["download-1"]]);
    expect(serviceMocks.markDownloadCompleted).not.toHaveBeenCalled();
  });
});
