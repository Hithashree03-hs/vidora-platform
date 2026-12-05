import { describe, it, expect, beforeAll, afterAll } from "vitest";
import "dotenv/config";
import type { PrismaClient } from "@prisma/client";
import {
  hasNoDisposablePostgresSetup,
  validateDisposablePostgresConfig,
  verifyDisposablePostgresIdentity,
  type DisposablePostgresIdentity,
} from "./helpers/accountSecurityDbSafety.js";

const suiteOptIn = "VIDORA_CALL_COLLABORATION_TEST_DB_DISPOSABLE";
const databaseSafetyOptions = {
  disposableMarker: suiteOptIn,
  databaseNamePrefix: "vidora_call_collaboration_it_",
  suiteLabel: "call-collaboration",
  dataDirectoryLabel: "call-collaboration-it",
} as const;
const databaseSafety = validateDisposablePostgresConfig(process.env, databaseSafetyOptions);
const skipForMissingOptIn = !databaseSafety.ok && hasNoDisposablePostgresSetup(process.env, databaseSafetyOptions);
if (!databaseSafety.ok && !skipForMissingOptIn) {
  throw new Error(`Call-collaboration integration tests blocked: ${databaseSafety.reason}`);
}

if (skipForMissingOptIn) {
  describe.skip("call-collaboration disposable database setup", () => {
    it.skip("requires the explicit suite and global disposable-database opt-ins", () => {});
  });
}

const guardedDescribe: typeof describe = skipForMissingOptIn
  ? ((_: string, __: () => void) => {}) as typeof describe
  : describe;

let prisma = undefined as unknown as PrismaClient;
type CallServiceModule = typeof import("../src/services/call.service.js");
let createMeeting = undefined as unknown as CallServiceModule["createMeeting"];
let joinMeeting = undefined as unknown as CallServiceModule["joinMeeting"];
let hostControl = undefined as unknown as CallServiceModule["hostControl"];
let sendCallSignal = undefined as unknown as CallServiceModule["sendCallSignal"];
let postMeetingChat = undefined as unknown as CallServiceModule["postMeetingChat"];
let getMeetingChatHistory = undefined as unknown as CallServiceModule["getMeetingChatHistory"];
let uploadMeetingFile = undefined as unknown as CallServiceModule["uploadMeetingFile"];
let listMeetingFiles = undefined as unknown as CallServiceModule["listMeetingFiles"];
let getMeetingFileForDownload = undefined as unknown as CallServiceModule["getMeetingFileForDownload"];
let CallError = undefined as unknown as CallServiceModule["CallError"];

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
    throw new Error("Call-collaboration integration tests blocked: live PostgreSQL identity could not be verified. No test records were written.");
  }
  prisma = verifiedPrisma;
  const callService = await import("../src/services/call.service.js");
  ({
    createMeeting,
    joinMeeting,
    hostControl,
    sendCallSignal,
    postMeetingChat,
    getMeetingChatHistory,
    uploadMeetingFile,
    listMeetingFiles,
    getMeetingFileForDownload,
    CallError,
  } = callService);
}

const USER_HOST = "collab-test-host-id";
const USER_GUEST = "collab-test-guest-id";
const USER_OUTSIDER = "collab-test-outsider-id";
const encryptedText = (label: string) => `enc:v1:${Buffer.from(label, "utf8").toString("base64url")}${"A".repeat(39)}`;
const encryptedFile = (content: string) => Buffer.concat([
  Buffer.from([0x56, 0x44, 0x46, 0x31]), // VDF1 encrypted-file envelope
  Buffer.alloc(12), // AES-GCM nonce
  Buffer.from(content, "utf8"),
  Buffer.alloc(16), // AES-GCM authentication tag
]);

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
    await ensureUser(USER_HOST, "Collab Host", "collab-host@test.local");
    await ensureUser(USER_GUEST, "Collab Guest", "collab-guest@test.local");
    await ensureUser(USER_OUTSIDER, "Collab Outsider", "collab-outsider@test.local");
  });

  afterAll(async () => {
    await prisma.meeting.deleteMany({
      where: {
        OR: [
          { hostId: USER_HOST },
          { hostId: USER_GUEST },
        ],
      },
    });
    await prisma.user.deleteMany({
      where: {
        id: { in: [USER_HOST, USER_GUEST, USER_OUTSIDER] },
      },
    });
    await prisma.$disconnect();
  });
}

guardedDescribe("In-call chat and history", () => {
  it("persists chat in PostgreSQL and returns history", async () => {
    const meeting = await createMeeting(USER_HOST, "Chat Test");
    await joinMeeting(USER_GUEST, meeting.code);

    const hostCiphertext = encryptedText("Welcome to the meeting!");
    const guestCiphertext = encryptedText("Thanks, happy to be here.");
    const msg1 = await postMeetingChat(USER_HOST, meeting.code, hostCiphertext);
    expect(msg1.text).toBe(hostCiphertext);
    expect(msg1.userId).toBe(USER_HOST);

    const msg2 = await postMeetingChat(USER_GUEST, meeting.code, guestCiphertext);
    expect(msg2.text).toBe(guestCiphertext);
    expect(msg2.userId).toBe(USER_GUEST);

    const history = await getMeetingChatHistory(USER_GUEST, meeting.code);
    expect(history.length).toBeGreaterThanOrEqual(2);
    expect(history.some((m) => m.text === hostCiphertext)).toBe(true);
    expect(history.some((m) => m.text === guestCiphertext)).toBe(true);
  });

  it("requires encrypted chat and enforces the ciphertext size limit", async () => {
    const meeting = await createMeeting(USER_HOST, "Length Test");
    await expect(postMeetingChat(USER_HOST, meeting.code, "")).rejects.toThrow("Chat messages must be end-to-end encrypted");
    await expect(postMeetingChat(USER_HOST, meeting.code, "plain text")).rejects.toThrow("Chat messages must be end-to-end encrypted");
    await expect(postMeetingChat(USER_HOST, meeting.code, `enc:v1:${"A".repeat(6000)}`)).rejects.toThrow("Chat messages must be end-to-end encrypted");
  });

  it("enforces chat restriction when disabled by host", async () => {
    const meeting = await createMeeting(USER_HOST, "Restrict Test");
    await joinMeeting(USER_GUEST, meeting.code);

    await hostControl(USER_HOST, meeting.code, "RESTRICT_CHAT");

    // Regular participant cannot chat
    await expect(postMeetingChat(USER_GUEST, meeting.code, encryptedText("Hello?"))).rejects.toThrow(
      "The host has disabled participant chat in this meeting.",
    );

    // Host can still chat
    const hostAnnouncement = encryptedText("Announcement from host");
    const hostMsg = await postMeetingChat(USER_HOST, meeting.code, hostAnnouncement);
    expect(hostMsg.text).toBe(hostAnnouncement);

    // Re-enable chat
    await hostControl(USER_HOST, meeting.code, "ALLOW_CHAT");
    const guestMessage = encryptedText("I can talk now!");
    const guestMsg = await postMeetingChat(USER_GUEST, meeting.code, guestMessage);
    expect(guestMsg.text).toBe(guestMessage);
  });
});

guardedDescribe("Emoji reactions", () => {
  it("broadcasts supported reactions to participants", async () => {
    const meeting = await createMeeting(USER_HOST, "Reaction Test");
    await joinMeeting(USER_GUEST, meeting.code);

    const result = sendCallSignal(USER_GUEST, meeting.code, "ALL", "REACTION", { emoji: "🎉" });
    expect("sent" in result && result.sent).toBe(true);
    expect("emoji" in result && result.emoji).toBe("🎉");
  });

  it("rejects unsupported emojis", async () => {
    const meeting = await createMeeting(USER_HOST, "Reaction Validation");
    expect(() => {
      sendCallSignal(USER_HOST, meeting.code, "ALL", "REACTION", { emoji: "💀" });
    }).toThrow("Reaction must be one of: ❤️, 👍, 👏, 🎉, 🔥, 😂.");
  });

  it("rate limits reactions to 1 per second per participant", async () => {
    const meeting = await createMeeting(USER_HOST, "Rate Limit Test");
    const first = sendCallSignal(USER_HOST, meeting.code, "ALL", "REACTION", { emoji: "🔥" });
    expect("sent" in first && first.sent).toBe(true);

    expect(() => {
      sendCallSignal(USER_HOST, meeting.code, "ALL", "REACTION", { emoji: "👍" });
    }).toThrow("Please wait before sending another reaction.");
  });
});

guardedDescribe("Moderator forced mute", () => {
  it("allows host to force mute a participant", async () => {
    const meeting = await createMeeting(USER_HOST, "Mute Test");
    await joinMeeting(USER_GUEST, meeting.code);

    await hostControl(USER_HOST, meeting.code, "MUTE_PARTICIPANT", USER_GUEST);

    // Verify participant is marked muted in database
    const dbParticipant = await prisma.meetingParticipant.findFirst({
      where: {
        meeting: { code: meeting.code },
        userId: USER_GUEST,
      },
    });
    expect(dbParticipant?.isMuted).toBe(true);
  });

  it("prevents non-moderators from muting others", async () => {
    const meeting = await createMeeting(USER_HOST, "Unauthorized Mute");
    await joinMeeting(USER_GUEST, meeting.code);

    await expect(
      hostControl(USER_GUEST, meeting.code, "MUTE_PARTICIPANT", USER_HOST),
    ).rejects.toThrow("Only the host or a co-host can change participant restrictions.");
  });
});

guardedDescribe("Meeting file sharing", () => {
  it("uploads a valid file and allows download by meeting participants", async () => {
    const meeting = await createMeeting(USER_HOST, "File Share Test");
    await joinMeeting(USER_GUEST, meeting.code);

    const testContent = encryptedFile("Hello Vidora call collaboration test file!");
    const uploaded = await uploadMeetingFile(USER_HOST, meeting.code, {
      fileName: "encrypted-meeting-file.vdf",
      mimeType: "application/octet-stream",
      buffer: testContent,
    });

    expect(uploaded.fileName).toBe("encrypted-meeting-file.vdf");
    expect(uploaded.fileSize).toBe(testContent.length);
    expect(uploaded.mimeType).toBe("application/octet-stream");

    // Guest lists files in meeting
    const files = await listMeetingFiles(USER_GUEST, meeting.code);
    expect(files.some((f) => f.id === uploaded.id)).toBe(true);

    // Guest downloads file
    const downloadInfo = await getMeetingFileForDownload(USER_GUEST, meeting.code, uploaded.id);
    expect(downloadInfo.fileName).toBe("encrypted-meeting-file.vdf");
    expect(downloadInfo.fileSize).toBe(testContent.length);
  });

  it("blocks dangerous executable file extensions", async () => {
    const meeting = await createMeeting(USER_HOST, "Security Test");
    const scriptContent = encryptedFile("echo evil");

    await expect(
      uploadMeetingFile(USER_HOST, meeting.code, {
        fileName: "malware.exe",
        mimeType: "application/octet-stream",
        buffer: scriptContent,
      }),
    ).rejects.toThrow("Executable and script files cannot be shared.");

    await expect(
      uploadMeetingFile(USER_HOST, meeting.code, {
        fileName: "attack.bat",
        mimeType: "text/plain",
        buffer: scriptContent,
      }),
    ).rejects.toThrow("Executable and script files cannot be shared.");
  });

  it("blocks files exceeding 10 MB", async () => {
    const meeting = await createMeeting(USER_HOST, "Size Test");
    const oversized = Buffer.alloc(11 * 1024 * 1024); // 11 MB

    await expect(
      uploadMeetingFile(USER_HOST, meeting.code, {
        fileName: "large.pdf",
        mimeType: "application/pdf",
        buffer: oversized,
      }),
    ).rejects.toThrow("File exceeds the maximum 10 MB limit.");
  });

  it("denies file access to non-participants", async () => {
    const meeting = await createMeeting(USER_HOST, "Non Participant Test");
    const testContent = encryptedFile("Confidential notes");
    const uploaded = await uploadMeetingFile(USER_HOST, meeting.code, {
      fileName: "encrypted-meeting-file.vdf",
      mimeType: "application/octet-stream",
      buffer: testContent,
    });

    await expect(listMeetingFiles(USER_OUTSIDER, meeting.code)).rejects.toThrow("Join this meeting first.");
    await expect(getMeetingFileForDownload(USER_OUTSIDER, meeting.code, uploaded.id)).rejects.toThrow("Join this meeting first.");
  });
});
