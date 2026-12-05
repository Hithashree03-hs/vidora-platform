import { tmpdir } from "node:os";
import { join } from "node:path";
import { readFile } from "node:fs/promises";
import { describe, expect, it, vi } from "vitest";
import {
  GLOBAL_DB_INTEGRATION_OPT_IN,
  hasNoDisposablePostgresSetup,
  prepareDisposablePostgresSuite,
  validateDisposablePostgresConfig,
  verifyDisposablePostgresIdentity,
  type DisposablePostgresGuardOptions,
} from "./helpers/accountSecurityDbSafety.js";

const options: DisposablePostgresGuardOptions = {
  disposableMarker: "VIDORA_CALL_MANAGEMENT_TEST_DB_DISPOSABLE",
  databaseNamePrefix: "vidora_call_management_it_",
  suiteLabel: "call-management",
  dataDirectoryLabel: "call-management-it",
};
const suffix = "0123456789abcdef";
const databaseName = `${options.databaseNamePrefix}${suffix}`;
const port = 55_432;
const temporaryRoot = tmpdir();
const dataDirectory = join(temporaryRoot, `vidora-${options.dataDirectoryLabel}-${suffix}`, "pgdata");

function safeEnvironment(): NodeJS.ProcessEnv {
  return {
    DATABASE_URL: `postgresql://postgres@127.0.0.1:${port}/${databaseName}?schema=public`,
    [GLOBAL_DB_INTEGRATION_OPT_IN]: "1",
    [options.disposableMarker]: "1",
    VIDORA_PG_TEST_DB: databaseName,
    VIDORA_PG_TEST_PORT: String(port),
    VIDORA_PG_TEST_DATA_DIR: dataDirectory,
  };
}

function matchingIdentity() {
  return { databaseName, address: "127.0.0.1", port, dataDirectory };
}

describe("disposable PostgreSQL integration guard", () => {
  it("accepts only the matching, dedicated loopback database identity", () => {
    const result = validateDisposablePostgresConfig(safeEnvironment(), options, temporaryRoot);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(verifyDisposablePostgresIdentity(result.config, matchingIdentity())).toEqual({ ok: true });
  });

  it("rejects missing global opt-in", () => {
    const env = safeEnvironment();
    delete env[GLOBAL_DB_INTEGRATION_OPT_IN];
    expect(validateDisposablePostgresConfig(env, options, temporaryRoot)).toMatchObject({
      ok: false,
      code: "missing_global_opt_in",
    });
  });

  it("rejects a missing per-suite disposable marker", () => {
    const env = safeEnvironment();
    delete env[options.disposableMarker];
    expect(validateDisposablePostgresConfig(env, options, temporaryRoot)).toMatchObject({
      ok: false,
      code: "missing_disposable_opt_in",
    });
  });

  it("rejects Neon and other remote database URLs", () => {
    const env = safeEnvironment();
    env.DATABASE_URL = "postgresql://user@ep-example.neon.tech/vidora_call_management_it_0123456789abcdef?sslmode=require";
    expect(validateDisposablePostgresConfig(env, options, temporaryRoot)).toMatchObject({
      ok: false,
      code: "unsafe_database_url",
    });
  });

  it.each(["vidora_development", "vidora_production"])("rejects a %s database URL", (name) => {
    const env = safeEnvironment();
    env.DATABASE_URL = `postgresql://postgres@127.0.0.1:${port}/${name}?schema=public`;
    expect(validateDisposablePostgresConfig(env, options, temporaryRoot)).toMatchObject({
      ok: false,
      code: "unsafe_database_url",
    });
  });

  it("rejects an invalid or ambiguous database URL", () => {
    const env = safeEnvironment();
    env.DATABASE_URL = "not-a-postgresql-url";
    expect(validateDisposablePostgresConfig(env, options, temporaryRoot)).toMatchObject({
      ok: false,
      code: "unsafe_database_url",
    });
  });

  it("rejects missing or mismatched disposable database identity", () => {
    const env = safeEnvironment();
    delete env.VIDORA_PG_TEST_DATA_DIR;
    expect(validateDisposablePostgresConfig(env, options, temporaryRoot)).toMatchObject({
      ok: false,
      code: "missing_identity",
    });

    const configured = validateDisposablePostgresConfig(safeEnvironment(), options, temporaryRoot);
    expect(configured.ok).toBe(true);
    if (!configured.ok) return;
    expect(verifyDisposablePostgresIdentity(configured.config, {
      ...matchingIdentity(),
      databaseName: "vidora_development",
    })).toMatchObject({ ok: false, code: "database_identity_mismatch" });
    expect(verifyDisposablePostgresIdentity(configured.config, {
      ...matchingIdentity(),
      address: "192.168.1.10",
    })).toMatchObject({ ok: false, code: "database_identity_mismatch" });
    expect(verifyDisposablePostgresIdentity(configured.config, {
      ...matchingIdentity(),
      port: port + 1,
    })).toMatchObject({ ok: false, code: "database_identity_mismatch" });
    expect(verifyDisposablePostgresIdentity(configured.config, {
      ...matchingIdentity(),
      dataDirectory: join(temporaryRoot, "different-cluster", "pgdata"),
    })).toMatchObject({ ok: false, code: "database_identity_mismatch" });
  });

  it("rejects a test data directory outside the system temporary directory", () => {
    const env = safeEnvironment();
    env.VIDORA_PG_TEST_DATA_DIR = join(temporaryRoot, "shared-postgres-data");
    expect(validateDisposablePostgresConfig(env, options, temporaryRoot)).toMatchObject({
      ok: false,
      code: "unsafe_database_url",
    });
  });

  it("rejects a database name that does not use the suite-specific prefix", () => {
    const env = safeEnvironment();
    env.VIDORA_PG_TEST_DB = "vidora_development";
    expect(validateDisposablePostgresConfig(env, options, temporaryRoot)).toMatchObject({
      ok: false,
      code: "unsafe_database_url",
    });
  });

  it("rejects a different data directory even when it is still under the temp root", () => {
    const env = safeEnvironment();
    env.VIDORA_PG_TEST_DATA_DIR = join(temporaryRoot, "vidora-call-management-it-other", "pgdata");
    expect(validateDisposablePostgresConfig(env, options, temporaryRoot)).toMatchObject({
      ok: false,
      code: "unsafe_database_url",
    });
  });

  it("skips without importing Prisma when no disposable setup was requested", async () => {
    const env = { DATABASE_URL: "postgresql://ordinary-development-db" };
    expect(hasNoDisposablePostgresSetup(env, options)).toBe(true);
    const loadPrisma = vi.fn(async (): Promise<never> => {
      throw new Error("Prisma must not be imported for an unconfigured suite.");
    });

    await expect(prepareDisposablePostgresSuite(options, env, temporaryRoot, loadPrisma)).resolves.toMatchObject({
      state: "skipped",
    });
    expect(loadPrisma).not.toHaveBeenCalled();
  });

  it("blocks partial or invalid opt-in before importing Prisma", async () => {
    const env = safeEnvironment();
    env.DATABASE_URL = "postgresql://user@db.example/vidora_call_management_it_0123456789abcdef";
    const loadPrisma = vi.fn(async (): Promise<never> => {
      throw new Error("Prisma must not be imported for an invalid URL.");
    });

    await expect(prepareDisposablePostgresSuite(options, env, temporaryRoot, loadPrisma)).rejects.toThrow(
      "call-management database tests blocked",
    );
    expect(loadPrisma).not.toHaveBeenCalled();
  });

  it("blocks a missing suite marker when the global database opt-in is present", async () => {
    const env = safeEnvironment();
    delete env[options.disposableMarker];
    const loadPrisma = vi.fn(async (): Promise<never> => {
      throw new Error("Prisma must not be imported without the suite marker.");
    });

    await expect(prepareDisposablePostgresSuite(options, env, temporaryRoot, loadPrisma)).rejects.toThrow(
      "call-management database tests blocked",
    );
    expect(loadPrisma).not.toHaveBeenCalled();
  });

  it("keeps Prisma and application imports after the guard in every guarded suite", async () => {
    const guardedSuites = [
      { file: "account-security-stage3.integration.test.ts", guard: "validateAccountSecurityDisposablePostgresConfig(" },
      { file: "call-management.test.ts", guard: "validateDisposablePostgresConfig(" },
      { file: "call-collaboration.test.ts", guard: "validateDisposablePostgresConfig(" },
      { file: "subscriptions-downloads.integration.test.ts", guard: "validateDisposablePostgresConfig(" },
      { file: "demo-plan-switching.test.ts", guard: "prepareDisposablePostgresSuite(" },
      { file: "login-security-phase2.test.ts", guard: "prepareDisposablePostgresSuite(" },
      { file: "session-management.test.ts", guard: "prepareDisposablePostgresSuite(" },
      { file: "security-alerts.test.ts", guard: "prepareDisposablePostgresSuite(" },
      { file: "stream-token-replay.test.ts", guard: "prepareDisposablePostgresSuite(" },
      { file: "comment-captcha-shared.integration.test.ts", guard: "prepareDisposablePostgresSuite(" },
      { file: "subscription-postgres-concurrency.integration.test.ts", guard: "prepareDisposablePostgresSuite(" },
    ];

    for (const suite of guardedSuites) {
      const source = await readFile(new URL(`./${suite.file}`, import.meta.url), "utf8");
      expect(source, suite.file).toContain(suite.guard);
      expect(source, suite.file).not.toMatch(/^\s*import\s+(?!type)[^\n]*from\s+["'](?:\.\.\/src\/(?:app|config\/prisma|services\/)|@prisma\/client)/mu);

      const guardIndex = source.indexOf(suite.guard);
      const prismaOrApplicationImportIndex = source.search(/(?<!typeof )import\(["'](?:\.\.\/src\/(?:app|config\/prisma|services\/)|@prisma\/client)/u);
      expect(guardIndex, suite.file).toBeGreaterThanOrEqual(0);
      expect(prismaOrApplicationImportIndex, suite.file).toBeGreaterThan(guardIndex);
    }
  });
});
