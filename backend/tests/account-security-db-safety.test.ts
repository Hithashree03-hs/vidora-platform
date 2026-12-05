import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  ACCOUNT_SECURITY_DISPOSABLE_DB_MARKER,
  validateAccountSecurityDisposablePostgresConfig,
  verifyAccountSecurityDisposablePostgresIdentity,
} from "./helpers/accountSecurityDbSafety.js";

const databaseName = "vidora_account_security_it_0123456789abcdef";
const port = 55_432;
const dataDirectory = join(tmpdir(), "vidora-account-security-it-0123456789abcdef", "pgdata");

function safeEnvironment(): NodeJS.ProcessEnv {
  return {
    DATABASE_URL: `postgresql://postgres@127.0.0.1:${port}/${databaseName}?schema=public`,
    VIDORA_ALLOW_DB_INTEGRATION_TESTS: "1",
    [ACCOUNT_SECURITY_DISPOSABLE_DB_MARKER]: "1",
    VIDORA_PG_TEST_DB: databaseName,
    VIDORA_PG_TEST_PORT: String(port),
    VIDORA_PG_TEST_DATA_DIR: dataDirectory,
  };
}

function matchingServerIdentity() {
  return {
    databaseName,
    address: "127.0.0.1",
    port,
    dataDirectory,
  };
}

describe("account-security disposable PostgreSQL guard", () => {
  it("permits only a matching, positively identified disposable database", () => {
    const config = validateAccountSecurityDisposablePostgresConfig(safeEnvironment());
    expect(config.ok).toBe(true);
    if (!config.ok) return;

    expect(verifyAccountSecurityDisposablePostgresIdentity(config.config, matchingServerIdentity())).toEqual({ ok: true });
  });

  it("blocks a production Neon URL", () => {
    const env = safeEnvironment();
    env.DATABASE_URL = "postgresql://user@ep-example.neon.tech/production?sslmode=require";
    expect(validateAccountSecurityDisposablePostgresConfig(env)).toMatchObject({ ok: false, code: "unsafe_database_url" });
  });

  it("blocks a development database URL even when it contains a test-like name", () => {
    const env = safeEnvironment();
    env.DATABASE_URL = "postgresql://postgres@localhost:5432/vidora_test?schema=public";
    expect(validateAccountSecurityDisposablePostgresConfig(env)).toMatchObject({ ok: false, code: "unsafe_database_url" });
  });

  it("blocks when the explicit disposable account-security marker is missing", () => {
    const env = safeEnvironment();
    delete env[ACCOUNT_SECURITY_DISPOSABLE_DB_MARKER];
    expect(validateAccountSecurityDisposablePostgresConfig(env)).toMatchObject({ ok: false, code: "missing_account_opt_in" });
  });

  it("blocks an invalid or ambiguous database URL", () => {
    const env = safeEnvironment();
    env.DATABASE_URL = "not-a-postgresql-url";
    expect(validateAccountSecurityDisposablePostgresConfig(env)).toMatchObject({ ok: false, code: "unsafe_database_url" });
  });

  it("blocks when PostgreSQL reports a different database identity", () => {
    const config = validateAccountSecurityDisposablePostgresConfig(safeEnvironment());
    expect(config.ok).toBe(true);
    if (!config.ok) return;

    expect(verifyAccountSecurityDisposablePostgresIdentity(config.config, {
      ...matchingServerIdentity(),
      databaseName: "vidora_development",
    })).toMatchObject({ ok: false });
  });
});
