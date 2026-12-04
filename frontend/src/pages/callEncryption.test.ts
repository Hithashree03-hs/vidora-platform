import { describe, expect, it } from "vitest";
import { webcrypto } from "node:crypto";
import {
  buildMeetingInviteUrl,
  createMeetingEncryptionKey,
  decryptMeetingFile,
  decryptMeetingText,
  encryptMeetingFile,
  encryptMeetingText,
  getMeetingInviteBaseUrl,
  isEncryptedMeetingFile,
  parseMeetingInvite,
  readMeetingEncryptionKey,
} from "./callEncryption";

const cryptoProvider = webcrypto as unknown as Crypto;

describe("meeting encryption invites", () => {
  it("uses the canonical deployed frontend origin for production invitations", () => {
    const inviteBaseUrl = getMeetingInviteBaseUrl("http://127.0.0.1:5173/calls", true);
    const invite = new URL(buildMeetingInviteUrl(inviteBaseUrl, "ROOM-42", "A".repeat(43)));

    expect(invite.origin).toBe("https://vidora-platform-umber.vercel.app");
    expect(invite.searchParams.get("meeting")).toBe("ROOM-42");
    expect(invite.hash).toBe(`#e2ee=${"A".repeat(43)}`);
  });

  it("keeps local invitation links on the active development origin", () => {
    expect(getMeetingInviteBaseUrl("https://tunnel.example/calls", false)).toBe("https://tunnel.example/calls");
  });

  it("creates a 256-bit URL-safe room key", () => {
    const cryptoProvider = {
      getRandomValues(bytes: Uint8Array) {
        bytes.forEach((_value, index) => { bytes[index] = index; });
        return bytes;
      },
    } as unknown as Crypto;
    const key = createMeetingEncryptionKey(cryptoProvider);
    expect(key).toMatch(/^[A-Za-z0-9_-]{43}$/u);
  });

  it("keeps the key in the invitation fragment so it is not sent with the HTTP request", () => {
    const key = "A".repeat(43);
    const invite = buildMeetingInviteUrl("https://vidora.example/calls", "ROOM-42", key);
    const parsed = new URL(invite);

    expect(parsed.searchParams.get("meeting")).toBe("ROOM-42");
    expect(parsed.hash).toBe(`#e2ee=${key}`);
    expect(readMeetingEncryptionKey(parsed.hash)).toBe(key);
    expect(parseMeetingInvite(invite)).toEqual({ roomCode: "ROOM-42", encryptionKey: key });
  });

  it("rejects malformed or truncated link keys", () => {
    expect(readMeetingEncryptionKey("#e2ee=short")).toBeNull();
    expect(parseMeetingInvite("ROOM-42")).toEqual({ roomCode: "ROOM-42", encryptionKey: null });
  });
});

describe("end-to-end encrypted meeting chat and files", () => {
  it("round trips chat text with an authenticated AES-GCM payload", async () => {
    const key = createMeetingEncryptionKey(cryptoProvider);
    const encrypted = await encryptMeetingText("Private meeting notes 🔐", key, cryptoProvider);
    expect(encrypted).not.toContain("Private meeting notes");
    await expect(decryptMeetingText(encrypted, key, cryptoProvider)).resolves.toBe("Private meeting notes 🔐");
  });

  it("rejects a wrong key and modified ciphertext", async () => {
    const key = createMeetingEncryptionKey(cryptoProvider);
    const wrongKey = createMeetingEncryptionKey(cryptoProvider);
    const encrypted = await encryptMeetingText("Confidential", key, cryptoProvider);
    await expect(decryptMeetingText(encrypted, wrongKey, cryptoProvider)).rejects.toThrow();
    const tamperIndex = "enc:v1:".length + 4;
    const replacement = encrypted[tamperIndex] === "A" ? "B" : "A";
    const tampered = `${encrypted.slice(0, tamperIndex)}${replacement}${encrypted.slice(tamperIndex + 1)}`;
    await expect(decryptMeetingText(tampered, key, cryptoProvider)).rejects.toThrow();
  });

  it("encrypts file content and original metadata before upload", async () => {
    const key = createMeetingEncryptionKey(cryptoProvider);
    const sourceBytes = new Uint8Array([0, 1, 2, 127, 128, 255]);
    const encrypted = await encryptMeetingFile("notes.txt", "text/plain", sourceBytes, key, cryptoProvider);
    expect(isEncryptedMeetingFile(encrypted)).toBe(true);
    expect([...encrypted]).not.toEqual([...sourceBytes]);
    await expect(decryptMeetingFile(encrypted, key, cryptoProvider)).resolves.toEqual({
      fileName: "notes.txt", mimeType: "text/plain", bytes: sourceBytes,
    });
  });
});
