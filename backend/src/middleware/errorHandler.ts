import type { NextFunction, Request, Response } from "express";

type HttpParseError = Error & {
  status?: number;
  statusCode?: number;
  type?: string;
};

/**
 * Global JSON error handler so malformed payloads and unhandled controller
 * errors always return structured JSON instead of Express's default HTML page
 * or development stack traces.
 */
export function errorHandler(
  err: unknown,
  _req: Request,
  res: Response,
  next: NextFunction,
): void {
  if (res.headersSent) {
    next(err);
    return;
  }

  const candidate = err as HttpParseError | null | undefined;
  const errorType = typeof candidate?.type === "string" ? candidate.type : "";
  const statusHint = candidate?.statusCode ?? candidate?.status;

  if (
    errorType === "entity.parse.failed"
    || (err instanceof SyntaxError && statusHint === 400 && "body" in err)
  ) {
    res.status(400).json({
      success: false,
      message: "Invalid JSON request body.",
    });
    return;
  }

  if (errorType === "entity.too.large" || statusHint === 413) {
    res.status(413).json({
      success: false,
      message: "Request payload is too large.",
    });
    return;
  }

  console.error(
    "[errorHandler]",
    err instanceof Error ? err.message : "Unhandled server error",
  );

  res.status(500).json({
    success: false,
    message: "Internal server error.",
  });
}
