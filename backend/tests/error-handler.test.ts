import express from "express";
import request from "supertest";
import { describe, expect, it, vi } from "vitest";
import app from "../src/app.js";
import { errorHandler } from "../src/middleware/errorHandler.js";

describe("Express JSON error handler", () => {
  it("returns 400 JSON instead of HTML when a request sends malformed JSON", async () => {
    const response = await request(app)
      .post("/api/v1/auth/login")
      .set("Content-Type", "application/json")
      .send("{invalid-json");

    expect(response.status).toBe(400);
    expect(response.headers["content-type"]).toContain("application/json");
    expect(response.body).toEqual({
      success: false,
      message: "Invalid JSON request body.",
    });
  });

  it("returns sanitized 500 JSON when a route forwards an unexpected error", async () => {
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const testApp = express();
    testApp.get("/boom", (_req, _res, next) => {
      next(new Error("Internal Postgres constraint details"));
    });
    testApp.use(errorHandler);

    const response = await request(testApp).get("/boom");

    expect(response.status).toBe(500);
    expect(response.headers["content-type"]).toContain("application/json");
    expect(response.body).toEqual({
      success: false,
      message: "Internal server error.",
    });
    expect(JSON.stringify(response.body)).not.toContain("Internal Postgres constraint details");
    consoleErrorSpy.mockRestore();
  });
});
