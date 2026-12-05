import { tmpdir } from "node:os";
import { isAbsolute, relative, resolve, sep } from "node:path";
import type { PrismaClient } from "@prisma/client";

export const GLOBAL_DB_INTEGRATION_OPT_IN = "VIDORA_ALLOW_DB_INTEGRATION_TESTS";
export const ACCOUNT_SECURITY_DISPOSABLE_DB_MARKER = "VIDORA_ACCOUNT_SECURITY_TEST_DB_DISPOSABLE";

export type DisposablePostgresIdentity = {
  databaseName: string;
  address: string | null;
  port: number | null;
  dataDirectory: string;
};

export type DisposablePostgresConfig = {
  suiteLabel: string;
  databaseName: string;
  port: number;
  dataDirectory: string;
};

export type DisposablePostgresFailureCode =
  | "missing_account_opt_in"
  | "missing_global_opt_in"
  | "missing_disposable_opt_in"
  | "missing_identity"
  | "unsafe_database_url"
  | "database_identity_mismatch";

export type DisposablePostgresConfigResult =
  | { ok: true; config: DisposablePostgresConfig }
  | { ok: false; code: DisposablePostgresFailureCode; reason: string };

export type DisposablePostgresIdentityResult =
  | { ok: true }
  | { ok: false; code: "database_identity_mismatch"; reason: string };

export type DisposablePostgresGuardOptions = {
  disposableMarker: string;
  databaseNamePrefix: string;
  suiteLabel: string;
  dataDirectoryLabel: string;
};

export type DisposablePostgresSuitePreparation =
  | { state: "ready"; config: DisposablePostgresConfig; prisma: PrismaClient }
  | { state: "skipped"; reason: string };

function failure(
  code: DisposablePostgresFailureCode,
  reason: string,
): DisposablePostgresConfigResult {
  return { ok: false, code, reason };
}

function normalizedPath(path: string): string {
  const normalized = resolve(path);
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

function isStrictChild(parent: string, child: string): boolean {
  const pathFromParent = relative(parent, child);
  return Boolean(pathFromParent) && pathFromParent !== ".." && !pathFromParent.startsWith(`..${sep}`) && !isAbsolute(pathFromParent);
}

/**
 * Validates configuration before importing application or Prisma modules.
 * The returned config intentionally excludes the database URL and credentials.
 */
export function validateDisposablePostgresConfig(
  env: NodeJS.ProcessEnv,
  options: DisposablePostgresGuardOptions,
  temporaryRoot = tmpdir(),
): DisposablePostgresConfigResult {
  if (env[options.disposableMarker] !== "1") {
    return failure("missing_disposable_opt_in", `Set ${options.disposableMarker}=1 only for this disposable integration database.`);
  }
  if (env[GLOBAL_DB_INTEGRATION_OPT_IN] !== "1") {
    return failure("missing_global_opt_in", `Set ${GLOBAL_DB_INTEGRATION_OPT_IN}=1 only for disposable database integration tests.`);
  }

  const databaseName = env.VIDORA_PG_TEST_DB;
  const portText = env.VIDORA_PG_TEST_PORT;
  const dataDirectory = env.VIDORA_PG_TEST_DATA_DIR;
  const databaseUrl = env.DATABASE_URL;
  if (!databaseName || !portText || !dataDirectory || !databaseUrl) {
    return failure("missing_identity", "Disposable PostgreSQL identity variables are incomplete.");
  }

  const port = Number(portText);
  const suffix = databaseName.startsWith(options.databaseNamePrefix)
    ? databaseName.slice(options.databaseNamePrefix.length)
    : "";
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || !/^[a-z0-9]{8,}$/u.test(suffix)) {
    return failure("unsafe_database_url", "Database identity does not match the dedicated test database naming rules.");
  }

  const expectedDirectory = resolve(
    temporaryRoot,
    `vidora-${options.dataDirectoryLabel}-${suffix}`,
    "pgdata",
  );
  if (!isAbsolute(dataDirectory) || normalizedPath(dataDirectory) !== normalizedPath(expectedDirectory)) {
    return failure("unsafe_database_url", "PostgreSQL data directory is not the unique test directory under the system temporary directory.");
  }
  if (!isStrictChild(normalizedPath(temporaryRoot), normalizedPath(dataDirectory))) {
    return failure("unsafe_database_url", "PostgreSQL data directory must be inside the system temporary directory.");
  }

  try {
    const parsed = new URL(databaseUrl);
    const pathDatabaseName = decodeURIComponent(parsed.pathname.replace(/^\/+/, ""));
    const queryEntries = [...parsed.searchParams.entries()];
    if (
      parsed.protocol !== "postgresql:" ||
      parsed.hostname !== "127.0.0.1" ||
      Number(parsed.port) !== port ||
      parsed.username !== "postgres" ||
      parsed.password !== "" ||
      parsed.hash !== "" ||
      queryEntries.length !== 1 ||
      queryEntries[0]?.[0] !== "schema" ||
      queryEntries[0]?.[1] !== "public" ||
      !databaseName.startsWith(options.databaseNamePrefix) ||
      pathDatabaseName !== databaseName
    ) {
      return failure("unsafe_database_url", "Database URL does not identify the expected loopback-only disposable PostgreSQL instance.");
    }
  } catch {
    return failure("unsafe_database_url", "Database URL is invalid or ambiguous.");
  }

  return {
    ok: true,
    config: { suiteLabel: options.suiteLabel, databaseName, port, dataDirectory: resolve(dataDirectory) },
  };
}

export function verifyDisposablePostgresIdentity(
  expected: DisposablePostgresConfig,
  actual: DisposablePostgresIdentity | undefined,
): DisposablePostgresIdentityResult {
  if (
    !actual ||
    actual.databaseName !== expected.databaseName ||
    actual.address !== "127.0.0.1" ||
    actual.port !== expected.port ||
    normalizedPath(actual.dataDirectory) !== normalizedPath(expected.dataDirectory)
  ) {
    return {
      ok: false,
      code: "database_identity_mismatch",
      reason: "Connected PostgreSQL identity does not match the dedicated disposable test database.",
    };
  }
  return { ok: true };
}

/**
 * Return true only when no disposable-test setup was requested at all.
 * DATABASE_URL is intentionally excluded because dotenv may load the ordinary
 * development URL; without explicit test markers it must never be contacted.
 */
export function hasNoDisposablePostgresSetup(
  env: NodeJS.ProcessEnv,
  options: DisposablePostgresGuardOptions,
): boolean {
  return [
    env[options.disposableMarker],
    env[GLOBAL_DB_INTEGRATION_OPT_IN],
    env.VIDORA_PG_TEST_DB,
    env.VIDORA_PG_TEST_PORT,
    env.VIDORA_PG_TEST_DATA_DIR,
  ].every((value) => !value);
}

/**
 * Checks the URL before importing Prisma, then verifies the connected cluster
 * with a read-only query. Call this at module evaluation time, before importing
 * application services or registering hooks that can mutate the database.
 */
export async function prepareDisposablePostgresSuite(
  options: DisposablePostgresGuardOptions,
  env: NodeJS.ProcessEnv = process.env,
  temporaryRoot = tmpdir(),
  loadPrisma: () => Promise<PrismaClient> = async () => {
    const { default: prisma } = await import("../../src/config/prisma.js");
    return prisma;
  },
): Promise<DisposablePostgresSuitePreparation> {
  const validation = validateDisposablePostgresConfig(env, options, temporaryRoot);
  if (!validation.ok) {
    if (hasNoDisposablePostgresSetup(env, options)) {
      return {
        state: "skipped",
        reason: `Set ${options.disposableMarker}=1 and ${GLOBAL_DB_INTEGRATION_OPT_IN}=1 only when using this suite's disposable PostgreSQL cluster.`,
      };
    }
    throw new Error(`${options.suiteLabel} database tests blocked: ${validation.reason}`);
  }

  let prisma: PrismaClient | undefined;
  try {
    prisma = await loadPrisma();
    await prisma.$connect();
    const rows = await prisma.$queryRaw<DisposablePostgresIdentity[]>`
      SELECT current_database() AS "databaseName",
             inet_server_addr()::text AS address,
             inet_server_port() AS port,
             current_setting('data_directory') AS "dataDirectory"
    `;
    const identity = verifyDisposablePostgresIdentity(validation.config, rows[0]);
    if (!identity.ok) throw new Error("Connected database identity mismatch.");
  } catch {
    await prisma?.$disconnect().catch(() => undefined);
    throw new Error(`${options.suiteLabel} database tests blocked: live PostgreSQL identity could not be verified. No test records were written.`);
  }

  if (!prisma) {
    throw new Error(`${options.suiteLabel} database tests blocked: Prisma could not be initialized.`);
  }
  return { state: "ready", config: validation.config, prisma };
}

const ACCOUNT_SECURITY_GUARD_OPTIONS: DisposablePostgresGuardOptions = {
  disposableMarker: ACCOUNT_SECURITY_DISPOSABLE_DB_MARKER,
  databaseNamePrefix: "vidora_account_security_it_",
  suiteLabel: "account-security",
  dataDirectoryLabel: "account-security-it",
};

export function hasNoAccountSecurityDisposablePostgresSetup(env: NodeJS.ProcessEnv): boolean {
  return hasNoDisposablePostgresSetup(env, ACCOUNT_SECURITY_GUARD_OPTIONS);
}

/** Backward-compatible account-security guard; its opt-in remains mandatory. */
export function validateAccountSecurityDisposablePostgresConfig(
  env: NodeJS.ProcessEnv,
  temporaryRoot = tmpdir(),
): DisposablePostgresConfigResult {
  const result = validateDisposablePostgresConfig(env, ACCOUNT_SECURITY_GUARD_OPTIONS, temporaryRoot);
  if (!result.ok && result.code === "missing_disposable_opt_in") {
    return { ...result, code: "missing_account_opt_in" };
  }
  return result;
}

/** Backward-compatible alias used by the existing account-security suite. */
export function verifyAccountSecurityDisposablePostgresIdentity(
  expected: DisposablePostgresConfig,
  actual: DisposablePostgresIdentity | undefined,
): DisposablePostgresIdentityResult {
  return verifyDisposablePostgresIdentity(expected, actual);
}
