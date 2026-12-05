/**
 * Phase 2 Integration Tests: Meeting Management and Security
 *
 * These tests use the real Prisma client and PostgreSQL database.
 * They verify meeting lifecycle, authorization, persistence, and token issuance.
 *
 * Run only against a verified, disposable loopback PostgreSQL test cluster.
 */
import "dotenv/config";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PrismaClient } from "@prisma/client";
import jwt from "jsonwebtoken";
import {
  hasNoDisposablePostgresSetup,
  validateDisposablePostgresConfig,
  verifyDisposablePostgresIdentity,
  type DisposablePostgresIdentity,
} from "./helpers/accountSecurityDbSafety.js";

const suiteOptIn = "VIDORA_CALL_MANAGEMENT_TEST_DB_DISPOSABLE";
const databaseSafetyOptions = {
  disposableMarker: suiteOptIn,
  databaseNamePrefix: "vidora_call_management_it_",
  suiteLabel: "call-management",
  dataDirectoryLabel: "call-management-it",
} as const;
const databaseSafety = validateDisposablePostgresConfig(process.env, databaseSafetyOptions);
const skipForMissingOptIn = !databaseSafety.ok && hasNoDisposablePostgresSetup(process.env, databaseSafetyOptions);
if (!databaseSafety.ok && !skipForMissingOptIn) {
  throw new Error(`Call-management integration tests blocked: ${databaseSafety.reason}`);
}

if (skipForMissingOptIn) {
  describe.skip("call-management disposable database setup", () => {
    it.skip("requires the explicit suite and global disposable-database opt-ins", () => {});
  });
}

const guardedDescribe: typeof describe = skipForMissingOptIn
  ? ((_: string, __: () => void) => {}) as typeof describe
  : describe;

let prisma = undefined as unknown as PrismaClient;
type CallServiceModule = typeof import("../src/services/call.service.js");
let CallError = undefined as unknown as CallServiceModule["CallError"];
let createMeeting = undefined as unknown as CallServiceModule["createMeeting"];
let generateParticipantMeetingToken = undefined as unknown as CallServiceModule["generateParticipantMeetingToken"];
let getMeetingDetails = undefined as unknown as CallServiceModule["getMeetingDetails"];
let hostControl = undefined as unknown as CallServiceModule["hostControl"];
let joinMeeting = undefined as unknown as CallServiceModule["joinMeeting"];
let leaveMeeting = undefined as unknown as CallServiceModule["leaveMeeting"];
let listUserMeetings = undefined as unknown as CallServiceModule["listUserMeetings"];

if (databaseSafety.ok) {
  const { default: verifiedPrisma } = await import("../src/config/prisma.js");
  try {
    await verifiedPrisma.$connect();
    const rows = await verifiedPrisma.$queryRaw<DisposablePostgresIdentity[]>`
      SELECT current_database() AS "databaseName",
             inet_server_addr()::text AS address,
             inet_server_port() AS port,
             current_setting('data_directory') AS "dataDirectory"
    `;
    const identityCheck = verifyDisposablePostgresIdentity(databaseSafety.config, rows[0]);
    if (!identityCheck.ok) throw new Error("Database identity mismatch.");
  } catch {
    await verifiedPrisma.$disconnect().catch(() => undefined);
    throw new Error("Call-management integration tests blocked: live PostgreSQL identity could not be verified. No test records were written.");
  }
  prisma = verifiedPrisma;
  const callService = await import("../src/services/call.service.js");
  ({
    CallError,
    createMeeting,
    generateParticipantMeetingToken,
    getMeetingDetails,
    hostControl,
    joinMeeting,
    leaveMeeting,
    listUserMeetings,
  } = callService);
}

// User IDs created exclusively for this test suite — cleaned up in afterAll
const USER_HOST = "mgmt-test-host-id";
const USER_GUEST = "mgmt-test-guest-id";
const USER_COHOST = "mgmt-test-cohost-id";
const USER_EXTRA = "mgmt-test-extra-id";
const USER_OUTSIDER = "mgmt-test-outsider-id";
const TEST_JWT_SECRET = "call-management-test-secret-with-more-than-32-characters";
const originalJwtSecret = process.env.JWT_SECRET;

async function ensureUser(id: string, name: string, email: string) {
  return prisma.user.upsert({
    where: { id },
    update: { name },
    create: {
      id,
      name,
      email,
      username: id,
      passwordHash: "test-only-not-real",
    },
  });
}

if (databaseSafety.ok) {
  beforeAll(async () => {
    process.env.JWT_SECRET = TEST_JWT_SECRET;
    await ensureUser(USER_HOST, "Host User", "mgmt-host@test.local");
    await ensureUser(USER_GUEST, "Guest User", "mgmt-guest@test.local");
    await ensureUser(USER_COHOST, "CoHost User", "mgmt-cohost@test.local");
    await ensureUser(USER_EXTRA, "Extra User", "mgmt-extra@test.local");
    await ensureUser(USER_OUTSIDER, "Outsider User", "mgmt-outsider@test.local");
  });

  afterAll(async () => {
    // Remove meetings (cascades to participants) created during this run
    await prisma.meeting.deleteMany({
      where: {
        OR: [
          { hostId: USER_HOST },
          { hostId: USER_COHOST },
          { hostId: USER_GUEST },
          { hostId: USER_EXTRA },
        ],
      },
    });
    // Remove test users
    await prisma.user.deleteMany({
      where: {
        id: { in: [USER_HOST, USER_GUEST, USER_COHOST, USER_EXTRA, USER_OUTSIDER] },
      },
    });
    await prisma.$disconnect();
    if (originalJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = originalJwtSecret;
  });
}

// ---------------------------------------------------------------------------
// Helper: generate a fresh meeting code not shared between tests
// ---------------------------------------------------------------------------
function uniqueTitle(label: string) {
  return `[Phase2Test] ${label} ${Date.now()}`;
}

// ---------------------------------------------------------------------------
// 1. Meeting creation
// ---------------------------------------------------------------------------
guardedDescribe("Meeting creation", () => {
  it("creates a meeting and persists it in PostgreSQL", async () => {
    const meeting = await createMeeting(USER_HOST, uniqueTitle("Create basic"));

    expect(meeting.id).toMatch(/^[A-Z0-9]{12}$/u);
    expect(meeting.code).toBe(meeting.id);
    expect(meeting.hostId).toBe(USER_HOST);
    expect(meeting.host).toBe(true);
    expect(meeting.participants).toHaveLength(1);
    expect(meeting.participants[0].userId).toBe(USER_HOST);

    // Verify row exists in PostgreSQL
    const dbRow = await prisma.meeting.findFirst({ where: { code: meeting.code } });
    expect(dbRow).not.toBeNull();
    expect(dbRow!.hostId).toBe(USER_HOST);
    expect(dbRow!.status).toBe("ACTIVE");
  });

  it("generates unique meeting codes across concurrent creates", async () => {
    const meetings = await Promise.all(
      Array.from({ length: 5 }, (_, i) =>
        createMeeting(USER_HOST, uniqueTitle(`Unique code ${i}`)),
      ),
    );
    const codes = meetings.map((m) => m.code);
    expect(new Set(codes).size).toBe(5);
  });

  it("stores the host as a participant with HOST role in the database", async () => {
    const meeting = await createMeeting(USER_HOST, uniqueTitle("Host role"));
    const dbParticipant = await prisma.meetingParticipant.findFirst({
      where: { meeting: { code: meeting.code }, userId: USER_HOST },
    });
    expect(dbParticipant).not.toBeNull();
    expect(dbParticipant!.role).toBe("HOST");
  });

  it("generates an invitation link containing the meeting code", async () => {
    const meeting = await createMeeting(USER_HOST, uniqueTitle("Invite link"));
    expect(meeting.invitationLink).toContain(meeting.code);
  });

  it("honours maxParticipants from input options", async () => {
    const meeting = await createMeeting(USER_HOST, {
      title: uniqueTitle("Max participants"),
      maxParticipants: 3,
    });
    const dbRow = await prisma.meeting.findFirst({ where: { code: meeting.code } });
    expect(dbRow!.maxParticipants).toBe(3);
  });

  it("enforces maxParticipants=2 for ONE_TO_ONE meetings", async () => {
    const meeting = await createMeeting(USER_HOST, {
      title: uniqueTitle("One to one cap"),
      type: "ONE_TO_ONE",
    });
    expect(meeting.maxParticipants).toBe(2);
    await joinMeeting(USER_GUEST, meeting.code);
    await expect(joinMeeting(USER_COHOST, meeting.code)).rejects.toMatchObject({ statusCode: 409 });
  });
});

// ---------------------------------------------------------------------------
// 2. Meeting listing
// ---------------------------------------------------------------------------
guardedDescribe("Meeting listing", () => {
  it("lists meetings where the user is host or participant", async () => {
    const m1 = await createMeeting(USER_HOST, uniqueTitle("List - host"));
    const m2 = await createMeeting(USER_GUEST, uniqueTitle("List - guest host"));
    await joinMeeting(USER_HOST, m2.code); // HOST joins guest's meeting as participant

    const list = await listUserMeetings(USER_HOST);
    const codes = list.map((m) => m.code);
    expect(codes).toContain(m1.code);
    expect(codes).toContain(m2.code);
  });

  it("does not include meetings the user has no connection to", async () => {
    const m = await createMeeting(USER_EXTRA, uniqueTitle("List - excluded"));
    const list = await listUserMeetings(USER_OUTSIDER);
    const codes = list.map((m) => m.code);
    expect(codes).not.toContain(m.code);
  });
});

// ---------------------------------------------------------------------------
// 3. Meeting details
// ---------------------------------------------------------------------------
guardedDescribe("Meeting details", () => {
  it("returns meeting details for a participant", async () => {
    const meeting = await createMeeting(USER_HOST, uniqueTitle("Details check"));
    const details = await getMeetingDetails(USER_HOST, meeting.code);

    expect(details.code).toBe(meeting.code);
    expect(details.hostId).toBe(USER_HOST);
    expect(details.status).toBe("ACTIVE");
  });

  it("throws 404 for a non-existent meeting code", async () => {
    await expect(getMeetingDetails(USER_HOST, "NONEXISTENT99")).rejects.toMatchObject({
      statusCode: 404,
    });
  });
});

// ---------------------------------------------------------------------------
// 4. Joining a meeting
// ---------------------------------------------------------------------------
guardedDescribe("Joining a meeting", () => {
  it("allows a user to join and records them in the database", async () => {
    const meeting = await createMeeting(USER_HOST, uniqueTitle("Join basic"));
    const joined = await joinMeeting(USER_GUEST, meeting.code);

    expect(joined.participants.map((p) => p.userId)).toContain(USER_GUEST);
    expect(joined.participants.map((p) => p.userId)).toContain(USER_HOST);

    const dbRow = await prisma.meetingParticipant.findFirst({
      where: {
        meeting: { code: meeting.code },
        userId: USER_GUEST,
      },
    });
    expect(dbRow).not.toBeNull();
    expect(dbRow!.leftAt).toBeNull();
  });

  it("handles repeated joins idempotently (re-join updates lastSeenAt without duplicating)", async () => {
    const meeting = await createMeeting(USER_HOST, uniqueTitle("Idempotent join"));
    await joinMeeting(USER_GUEST, meeting.code);
    await joinMeeting(USER_GUEST, meeting.code); // second join

    const joined = await joinMeeting(USER_GUEST, meeting.code); // third join
    const guestEntries = joined.participants.filter((p) => p.userId === USER_GUEST);
    expect(guestEntries).toHaveLength(1);

    const dbRows = await prisma.meetingParticipant.findMany({
      where: { meeting: { code: meeting.code }, userId: USER_GUEST },
    });
    expect(dbRows).toHaveLength(1);
  });

  it("enforces the participant limit", async () => {
    const meeting = await createMeeting(USER_HOST, {
      title: uniqueTitle("Participant limit"),
      maxParticipants: 2,
    });
    await joinMeeting(USER_GUEST, meeting.code); // fills slot 2

    await expect(joinMeeting(USER_COHOST, meeting.code)).rejects.toMatchObject({
      statusCode: 409,
    });
  });

  it("blocks joining a locked meeting for non-hosts", async () => {
    const meeting = await createMeeting(USER_HOST, uniqueTitle("Lock join block"));
    await hostControl(USER_HOST, meeting.code, "LOCK");

    await expect(joinMeeting(USER_GUEST, meeting.code)).rejects.toMatchObject({
      statusCode: 403,
    });
  });

  it("allows the host to join their own locked meeting", async () => {
    const meeting = await createMeeting(USER_HOST, uniqueTitle("Host joins locked"));
    await leaveMeeting(USER_HOST, meeting.code); // host leaves
    await hostControl(USER_HOST, meeting.code, "LOCK").catch(() => null); // may fail if not in room

    // Host should still be able to rejoin their meeting even if locked
    const rejoined = await joinMeeting(USER_HOST, meeting.code);
    expect(rejoined.host).toBe(true);
  });

  it("blocks a removed participant from rejoining", async () => {
    const meeting = await createMeeting(USER_HOST, uniqueTitle("Remove rejoin block"));
    await joinMeeting(USER_GUEST, meeting.code);
    await hostControl(USER_HOST, meeting.code, "REMOVE", USER_GUEST);

    await expect(joinMeeting(USER_GUEST, meeting.code)).rejects.toMatchObject({
      statusCode: 403,
    });
  });

  it("blocks joining an ended meeting", async () => {
    const meeting = await createMeeting(USER_HOST, uniqueTitle("Ended join block"));
    await joinMeeting(USER_GUEST, meeting.code);
    await hostControl(USER_HOST, meeting.code, "END");

    await expect(joinMeeting(USER_COHOST, meeting.code)).rejects.toMatchObject({
      statusCode: 410,
    });
  });
});

// ---------------------------------------------------------------------------
// 5. Leaving a meeting
// ---------------------------------------------------------------------------
guardedDescribe("Leaving a meeting", () => {
  it("removes the participant from the in-memory room and sets leftAt in DB", async () => {
    const meeting = await createMeeting(USER_HOST, uniqueTitle("Leave basic"));
    await joinMeeting(USER_GUEST, meeting.code);
    await leaveMeeting(USER_GUEST, meeting.code);

    const dbRow = await prisma.meetingParticipant.findFirst({
      where: { meeting: { code: meeting.code }, userId: USER_GUEST },
    });
    expect(dbRow!.leftAt).not.toBeNull();
  });

  it("handles repeated leave requests idempotently", async () => {
    const meeting = await createMeeting(USER_HOST, uniqueTitle("Idempotent leave"));
    await joinMeeting(USER_GUEST, meeting.code);
    await leaveMeeting(USER_GUEST, meeting.code);
    // Second leave should not throw
    await expect(leaveMeeting(USER_GUEST, meeting.code)).resolves.toMatchObject({ left: true });
  });

  it("transfers host to a remaining participant when host leaves", async () => {
    const meeting = await createMeeting(USER_HOST, uniqueTitle("Host transfer on leave"));
    await joinMeeting(USER_GUEST, meeting.code);
    await leaveMeeting(USER_HOST, meeting.code);

    // The room now exists with a new host — verify details can be fetched
    const details = await getMeetingDetails(USER_GUEST, meeting.code);
    expect(details.hostId).toBe(USER_GUEST);
  });

  it("promotes co-host first when host leaves", async () => {
    const meeting = await createMeeting(USER_HOST, uniqueTitle("Cohost promoted on leave"));
    await joinMeeting(USER_COHOST, meeting.code);
    await joinMeeting(USER_GUEST, meeting.code);
    await hostControl(USER_HOST, meeting.code, "ASSIGN_COHOST", USER_COHOST);
    await leaveMeeting(USER_HOST, meeting.code);

    const details = await getMeetingDetails(USER_COHOST, meeting.code);
    expect(details.hostId).toBe(USER_COHOST);
  });
});

// ---------------------------------------------------------------------------
// 6. Host and co-host authorization
// ---------------------------------------------------------------------------
guardedDescribe("Host and co-host authorization", () => {
  it("only allows the host to lock and unlock the meeting", async () => {
    const meeting = await createMeeting(USER_HOST, uniqueTitle("Lock/unlock auth"));
    await joinMeeting(USER_GUEST, meeting.code);

    await expect(hostControl(USER_GUEST, meeting.code, "LOCK")).rejects.toMatchObject({
      statusCode: 403,
    });
    const locked = await hostControl(USER_HOST, meeting.code, "LOCK");
    expect(locked.locked).toBe(true);

    const unlocked = await hostControl(USER_HOST, meeting.code, "UNLOCK");
    expect(unlocked.locked).toBe(false);
  });

  it("only allows the host to assign and revoke co-host", async () => {
    const meeting = await createMeeting(USER_HOST, uniqueTitle("Cohost assign auth"));
    await joinMeeting(USER_COHOST, meeting.code);
    await joinMeeting(USER_GUEST, meeting.code);

    await expect(hostControl(USER_GUEST, meeting.code, "ASSIGN_COHOST", USER_COHOST)).rejects.toMatchObject({
      statusCode: 403,
    });

    const assigned = await hostControl(USER_HOST, meeting.code, "ASSIGN_COHOST", USER_COHOST);
    expect(assigned.coHostUserIds).toContain(USER_COHOST);

    const revoked = await hostControl(USER_HOST, meeting.code, "REVOKE_COHOST", USER_COHOST);
    expect(revoked.coHostUserIds).not.toContain(USER_COHOST);
  });

  it("allows co-host to restrict and restore chat", async () => {
    const meeting = await createMeeting(USER_HOST, uniqueTitle("Cohost chat restriction"));
    await joinMeeting(USER_COHOST, meeting.code);
    await joinMeeting(USER_GUEST, meeting.code);
    await hostControl(USER_HOST, meeting.code, "ASSIGN_COHOST", USER_COHOST);

    const restricted = await hostControl(USER_COHOST, meeting.code, "RESTRICT_CHAT");
    expect(restricted.chatRestricted).toBe(true);

    await expect(hostControl(USER_GUEST, meeting.code, "ALLOW_CHAT")).rejects.toMatchObject({
      statusCode: 403,
    });

    const restored = await hostControl(USER_COHOST, meeting.code, "ALLOW_CHAT");
    expect(restored.chatRestricted).toBe(false);
  });

  it("only allows the host to remove participants", async () => {
    const meeting = await createMeeting(USER_HOST, uniqueTitle("Remove auth"));
    await joinMeeting(USER_GUEST, meeting.code);
    await joinMeeting(USER_COHOST, meeting.code);

    await expect(hostControl(USER_GUEST, meeting.code, "REMOVE", USER_COHOST)).rejects.toMatchObject({
      statusCode: 403,
    });

    const result = await hostControl(USER_HOST, meeting.code, "REMOVE", USER_GUEST);
    expect(result).toBeDefined();
  });

  it("only allows the host to end the meeting", async () => {
    const meeting = await createMeeting(USER_HOST, uniqueTitle("End auth"));
    await joinMeeting(USER_GUEST, meeting.code);
    await joinMeeting(USER_COHOST, meeting.code);
    await hostControl(USER_HOST, meeting.code, "ASSIGN_COHOST", USER_COHOST);

    await expect(hostControl(USER_COHOST, meeting.code, "END")).rejects.toMatchObject({
      statusCode: 403,
    });
    await expect(hostControl(USER_GUEST, meeting.code, "END")).rejects.toMatchObject({
      statusCode: 403,
    });

    await hostControl(USER_HOST, meeting.code, "END");
    const dbRow = await prisma.meeting.findFirst({ where: { code: meeting.code } });
    expect(dbRow!.status).toBe("ENDED");
  });

  it("persists lock state in the database", async () => {
    const meeting = await createMeeting(USER_HOST, uniqueTitle("Lock persistence"));
    await hostControl(USER_HOST, meeting.code, "LOCK");

    const dbRow = await prisma.meeting.findFirst({ where: { code: meeting.code } });
    expect(dbRow!.isLocked).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// 7. Concurrent worker claim test (concurrent joins)
// ---------------------------------------------------------------------------
guardedDescribe("Concurrent participant handling", () => {
  it("does not duplicate a participant when two concurrent joins occur", async () => {
    const meeting = await createMeeting(USER_HOST, uniqueTitle("Concurrent join"));

    // Fire two joinMeeting calls for the same user simultaneously
    const [r1, r2] = await Promise.all([
      joinMeeting(USER_GUEST, meeting.code),
      joinMeeting(USER_GUEST, meeting.code),
    ]);

    const guestCountR1 = r1.participants.filter((p) => p.userId === USER_GUEST).length;
    const guestCountR2 = r2.participants.filter((p) => p.userId === USER_GUEST).length;
    expect(guestCountR1).toBe(1);
    expect(guestCountR2).toBe(1);

    const dbRows = await prisma.meetingParticipant.findMany({
      where: { meeting: { code: meeting.code }, userId: USER_GUEST },
    });
    expect(dbRows).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// 8. Token authorization
// ---------------------------------------------------------------------------
guardedDescribe("Token authorization", () => {
  it("issues a valid signed JWT for an active participant", async () => {
    const meeting = await createMeeting(USER_HOST, uniqueTitle("Token issuance"));

    const tokenData = await generateParticipantMeetingToken(USER_HOST, meeting.code);
    expect(tokenData.token).toBeTruthy();
    expect(tokenData.roomCode).toBe(meeting.code);
    expect(tokenData.role).toBe("HOST");
    expect(["livekit", "webrtc-signaling"]).toContain(tokenData.provider);

    // Verify the token signature (Vidora fallback token)
    if (tokenData.provider === "webrtc-signaling") {
      const decoded = jwt.verify(tokenData.token, TEST_JWT_SECRET) as Record<string, unknown>;
      expect(decoded.userId).toBe(USER_HOST);
      expect(decoded.type).toBe("CALL_ACCESS_TOKEN");
    }
  });

  it("refuses to issue a P2P call token without a configured signing secret", async () => {
    const meeting = await createMeeting(USER_HOST, uniqueTitle("Missing call signing secret"));
    const liveKitValues = [process.env.LIVEKIT_URL, process.env.LIVEKIT_API_KEY, process.env.LIVEKIT_API_SECRET];
    delete process.env.LIVEKIT_URL;
    delete process.env.LIVEKIT_API_KEY;
    delete process.env.LIVEKIT_API_SECRET;
    delete process.env.JWT_SECRET;

    try {
      await expect(generateParticipantMeetingToken(USER_HOST, meeting.code)).rejects.toMatchObject({
        statusCode: 503,
        message: "Call service is not configured correctly.",
      });
    } finally {
      if (liveKitValues[0] === undefined) delete process.env.LIVEKIT_URL;
      else process.env.LIVEKIT_URL = liveKitValues[0];
      if (liveKitValues[1] === undefined) delete process.env.LIVEKIT_API_KEY;
      else process.env.LIVEKIT_API_KEY = liveKitValues[1];
      if (liveKitValues[2] === undefined) delete process.env.LIVEKIT_API_SECRET;
      else process.env.LIVEKIT_API_SECRET = liveKitValues[2];
      process.env.JWT_SECRET = TEST_JWT_SECRET;
    }
  });

  it("denies token issuance to a user not in the meeting", async () => {
    const meeting = await createMeeting(USER_HOST, uniqueTitle("Token outsider"));

    await expect(
      generateParticipantMeetingToken(USER_OUTSIDER, meeting.code),
    ).rejects.toMatchObject({ statusCode: 403 });
  });

  it("denies token issuance after the meeting has ended", async () => {
    const meeting = await createMeeting(USER_HOST, uniqueTitle("Token ended meeting"));
    await hostControl(USER_HOST, meeting.code, "END");

    await expect(
      generateParticipantMeetingToken(USER_HOST, meeting.code),
    ).rejects.toMatchObject({ statusCode: 410 });
  });

  it("issues CO_HOST role token when user is a co-host", async () => {
    const meeting = await createMeeting(USER_HOST, uniqueTitle("Token cohost role"));
    await joinMeeting(USER_COHOST, meeting.code);
    await hostControl(USER_HOST, meeting.code, "ASSIGN_COHOST", USER_COHOST);

    const tokenData = await generateParticipantMeetingToken(USER_COHOST, meeting.code);
    expect(tokenData.role).toBe("CO_HOST");
  });
});

// ---------------------------------------------------------------------------
// 9. Database persistence across service restarts (cold in-memory)
// ---------------------------------------------------------------------------
guardedDescribe("Database persistence", () => {
  it("meeting record survives and can be found after creation", async () => {
    const meeting = await createMeeting(USER_HOST, uniqueTitle("DB persistence"));

    // Directly query the database (bypassing in-memory cache)
    const dbMeeting = await prisma.meeting.findFirst({
      where: { code: meeting.code },
      include: { participants: true },
    });

    expect(dbMeeting).not.toBeNull();
    expect(dbMeeting!.code).toBe(meeting.code);
    expect(dbMeeting!.hostId).toBe(USER_HOST);
    expect(dbMeeting!.participants).toHaveLength(1);
    expect(dbMeeting!.participants[0].role).toBe("HOST");
  });

  it("participant record reflects leftAt after leaving", async () => {
    const meeting = await createMeeting(USER_HOST, uniqueTitle("Leave persistence"));
    await joinMeeting(USER_GUEST, meeting.code);
    await leaveMeeting(USER_GUEST, meeting.code);

    const dbParticipant = await prisma.meetingParticipant.findFirst({
      where: { meeting: { code: meeting.code }, userId: USER_GUEST },
    });
    expect(dbParticipant!.leftAt).not.toBeNull();
  });

  it("ended meeting is marked ENDED in the database", async () => {
    const meeting = await createMeeting(USER_HOST, uniqueTitle("End persistence"));
    await joinMeeting(USER_GUEST, meeting.code);
    await hostControl(USER_HOST, meeting.code, "END");

    const dbMeeting = await prisma.meeting.findFirst({ where: { code: meeting.code } });
    expect(dbMeeting!.status).toBe("ENDED");
    expect(dbMeeting!.endedAt).not.toBeNull();
  });

  it("removed participant is flagged isRemoved=true in the database", async () => {
    const meeting = await createMeeting(USER_HOST, uniqueTitle("Remove persistence"));
    await joinMeeting(USER_GUEST, meeting.code);
    await hostControl(USER_HOST, meeting.code, "REMOVE", USER_GUEST);

    const dbParticipant = await prisma.meetingParticipant.findFirst({
      where: { meeting: { code: meeting.code }, userId: USER_GUEST },
    });
    expect(dbParticipant!.isRemoved).toBe(true);
  });

  it("co-host role is persisted in the database when assigned", async () => {
    const meeting = await createMeeting(USER_HOST, uniqueTitle("Cohost persistence"));
    await joinMeeting(USER_COHOST, meeting.code);
    await hostControl(USER_HOST, meeting.code, "ASSIGN_COHOST", USER_COHOST);

    const dbParticipant = await prisma.meetingParticipant.findFirst({
      where: { meeting: { code: meeting.code }, userId: USER_COHOST },
    });
    expect(dbParticipant!.role).toBe("CO_HOST");
  });
});

// ---------------------------------------------------------------------------
// 10. Meeting termination via CANCEL
// ---------------------------------------------------------------------------
guardedDescribe("Meeting cancellation", () => {
  it("marks the meeting as CANCELLED in the database", async () => {
    const meeting = await createMeeting(USER_HOST, uniqueTitle("Cancel meeting"));
    await joinMeeting(USER_GUEST, meeting.code);
    await hostControl(USER_HOST, meeting.code, "CANCEL");

    const dbMeeting = await prisma.meeting.findFirst({ where: { code: meeting.code } });
    expect(dbMeeting!.status).toBe("CANCELLED");
  });

  it("blocks joining a cancelled meeting", async () => {
    const meeting = await createMeeting(USER_HOST, uniqueTitle("Join cancelled block"));
    await hostControl(USER_HOST, meeting.code, "CANCEL");

    await expect(joinMeeting(USER_GUEST, meeting.code)).rejects.toMatchObject({
      statusCode: 410,
    });
  });
});

// ---------------------------------------------------------------------------
// 11. Unauthorized access
// ---------------------------------------------------------------------------
guardedDescribe("Unauthorized meeting access", () => {
  it("throws 403 when a non-participant tries to get the meeting state", async () => {
    const meeting = await createMeeting(USER_HOST, uniqueTitle("State auth"));
    // USER_OUTSIDER never joined
    await expect(
      generateParticipantMeetingToken(USER_OUTSIDER, meeting.code),
    ).rejects.toMatchObject({ statusCode: 403 });
  });

  it("throws 404 for a completely unknown meeting code", async () => {
    await expect(joinMeeting(USER_HOST, "BADCODE12345")).rejects.toMatchObject({
      statusCode: 404,
    });
  });

  it("prevents non-host from assigning co-host", async () => {
    const meeting = await createMeeting(USER_HOST, uniqueTitle("Assign cohost non-host"));
    await joinMeeting(USER_GUEST, meeting.code);
    await joinMeeting(USER_COHOST, meeting.code);

    await expect(
      hostControl(USER_GUEST, meeting.code, "ASSIGN_COHOST", USER_COHOST),
    ).rejects.toMatchObject({ statusCode: 403 });
  });

  it("denies private room details to non-participants and removed users", async () => {
    const meeting = await createMeeting(USER_HOST, uniqueTitle("Private room details auth"));
    await joinMeeting(USER_GUEST, meeting.code);

    await expect(getMeetingDetails(USER_OUTSIDER, meeting.code)).rejects.toMatchObject({
      statusCode: 403,
    });

    await hostControl(USER_HOST, meeting.code, "REMOVE", USER_GUEST);
    await expect(getMeetingDetails(USER_GUEST, meeting.code)).rejects.toMatchObject({
      statusCode: 403,
    });
    const guestMeetings = await listUserMeetings(USER_GUEST);
    expect(guestMeetings.map((m) => m.code)).not.toContain(meeting.code);
  });

  it("preserves host-forced mute state on idempotent rejoin", async () => {
    const meeting = await createMeeting(USER_HOST, uniqueTitle("Forced mute preserved on rejoin"));
    await joinMeeting(USER_GUEST, meeting.code);
    await hostControl(USER_HOST, meeting.code, "MUTE_PARTICIPANT", USER_GUEST);

    const rejoined = await joinMeeting(USER_GUEST, meeting.code);
    const guest = rejoined.participants.find((p) => p.userId === USER_GUEST);
    expect(guest?.muted).toBe(true);
  });

  it("allows brief UNLOAD refresh recovery in a locked meeting while blocking explicit leave rejoin", async () => {
    const meeting = await createMeeting(USER_HOST, uniqueTitle("Locked refresh grace"));
    await joinMeeting(USER_GUEST, meeting.code);
    await hostControl(USER_HOST, meeting.code, "LOCK");

    await leaveMeeting(USER_GUEST, meeting.code, "UNLOAD");
    const refreshed = await joinMeeting(USER_GUEST, meeting.code);
    expect(refreshed.participants.some((p) => p.userId === USER_GUEST)).toBe(true);

    await leaveMeeting(USER_GUEST, meeting.code);
    await expect(joinMeeting(USER_GUEST, meeting.code)).rejects.toMatchObject({ statusCode: 403 });
  });
});
