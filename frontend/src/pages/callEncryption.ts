export const MEETING_ENCRYPTION_FRAGMENT_KEY = "e2ee";
export const ENCRYPTED_MEETING_TEXT_PREFIX = "enc:v1:";
export const PRODUCTION_MEETING_APP_URL = "https://vidora-platform-umber.vercel.app/";
const ENCRYPTED_FILE_MAGIC = new Uint8Array([0x56, 0x44, 0x46, 0x31]); // VDF1
const GCM_IV_BYTES = 12;

export type MeetingInviteParts = {
  roomCode: string;
  encryptionKey: string | null;
};

export function getMeetingInviteBaseUrl(currentUrl: string, isProduction: boolean): string {
  return isProduction ? PRODUCTION_MEETING_APP_URL : currentUrl;
}

export function createMeetingEncryptionKey(cryptoProvider: Crypto = globalThis.crypto): string {
  if (!cryptoProvider?.getRandomValues) throw new Error("Secure random number generation is unavailable in this browser.");
  const bytes = cryptoProvider.getRandomValues(new Uint8Array(32));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/gu, "-").replace(/\//gu, "_").replace(/=+$/gu, "");
}

export function readMeetingEncryptionKey(fragment: string): string | null {
  const params = new URLSearchParams(fragment.replace(/^#/u, ""));
  const key = params.get(MEETING_ENCRYPTION_FRAGMENT_KEY);
  return key && /^[A-Za-z0-9_-]{43}$/u.test(key) ? key : null;
}

export function parseMeetingInvite(value: string): MeetingInviteParts {
  const trimmed = value.trim();
  try {
    const url = new URL(trimmed);
    return {
      roomCode: url.searchParams.get("meeting")?.trim() ?? "",
      encryptionKey: readMeetingEncryptionKey(url.hash),
    };
  } catch {
    return { roomCode: trimmed, encryptionKey: null };
  }
}

export function buildMeetingInviteUrl(baseUrl: string, roomCode: string, encryptionKey: string | null): string {
  const url = new URL(baseUrl);
  url.searchParams.set("meeting", roomCode);
  url.hash = encryptionKey
    ? new URLSearchParams({ [MEETING_ENCRYPTION_FRAGMENT_KEY]: encryptionKey }).toString()
    : "";
  return url.toString();
}

function keyBytes(key: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]{43}$/u.test(key)) throw new Error("The meeting encryption key is missing or invalid.");
  const binary = atob(key.replace(/-/gu, "+").replace(/_/gu, "/") + "=");
  const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  if (bytes.length !== 32) throw new Error("The meeting encryption key is missing or invalid.");
  return bytes;
}

async function importMeetingKey(key: string, cryptoProvider: Crypto): Promise<CryptoKey> {
  if (!cryptoProvider?.subtle || !cryptoProvider.getRandomValues) throw new Error("Secure meeting encryption is unavailable in this browser.");
  return cryptoProvider.subtle.importKey("raw", keyBytes(key), { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const result = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }
  return result;
}

export function encodeBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return btoa(binary);
}

export function decodeBase64(value: string): Uint8Array {
  return Uint8Array.from(atob(value), (character) => character.charCodeAt(0));
}

export function isEncryptedMeetingText(value: string): boolean {
  return value.startsWith(ENCRYPTED_MEETING_TEXT_PREFIX);
}

export async function encryptMeetingText(text: string, encryptionKey: string, cryptoProvider: Crypto = globalThis.crypto): Promise<string> {
  const key = await importMeetingKey(encryptionKey, cryptoProvider);
  const iv = cryptoProvider.getRandomValues(new Uint8Array(GCM_IV_BYTES));
  const ciphertext = new Uint8Array(await cryptoProvider.subtle.encrypt(
    { name: "AES-GCM", iv }, key, new TextEncoder().encode(text),
  ));
  return `${ENCRYPTED_MEETING_TEXT_PREFIX}${encodeBase64(concatBytes(iv, ciphertext)).replace(/\+/gu, "-").replace(/\//gu, "_").replace(/=+$/gu, "")}`;
}

export async function decryptMeetingText(value: string, encryptionKey: string, cryptoProvider: Crypto = globalThis.crypto): Promise<string> {
  if (!isEncryptedMeetingText(value)) throw new Error("This message is not an encrypted Vidora meeting message.");
  const key = await importMeetingKey(encryptionKey, cryptoProvider);
  const encoded = value.slice(ENCRYPTED_MEETING_TEXT_PREFIX.length);
  const bytes = decodeBase64(encoded.replace(/-/gu, "+").replace(/_/gu, "/") + "=".repeat((4 - encoded.length % 4) % 4));
  if (bytes.length <= GCM_IV_BYTES) throw new Error("Encrypted meeting message is incomplete.");
  const plaintext = await cryptoProvider.subtle.decrypt(
    { name: "AES-GCM", iv: bytes.slice(0, GCM_IV_BYTES) }, key, bytes.slice(GCM_IV_BYTES),
  );
  return new TextDecoder("utf-8", { fatal: true }).decode(plaintext);
}

export type DecryptedMeetingFile = { fileName: string; mimeType: string; bytes: Uint8Array };

export async function encryptMeetingFile(
  fileName: string,
  mimeType: string,
  bytes: Uint8Array,
  encryptionKey: string,
  cryptoProvider: Crypto = globalThis.crypto,
): Promise<Uint8Array> {
  const safeName = fileName.trim().slice(0, 255) || "shared-file";
  const safeMime = mimeType.trim().slice(0, 100) || "application/octet-stream";
  const metadata = new TextEncoder().encode(JSON.stringify({ fileName: safeName, mimeType: safeMime }));
  const length = new Uint8Array(4);
  new DataView(length.buffer).setUint32(0, metadata.length);
  const packaged = concatBytes(length, metadata, bytes);
  const key = await importMeetingKey(encryptionKey, cryptoProvider);
  const iv = cryptoProvider.getRandomValues(new Uint8Array(GCM_IV_BYTES));
  const ciphertext = new Uint8Array(await cryptoProvider.subtle.encrypt({ name: "AES-GCM", iv }, key, packaged));
  return concatBytes(ENCRYPTED_FILE_MAGIC, iv, ciphertext);
}

export function isEncryptedMeetingFile(bytes: Uint8Array): boolean {
  return bytes.length > ENCRYPTED_FILE_MAGIC.length && ENCRYPTED_FILE_MAGIC.every((byte, index) => bytes[index] === byte);
}

export async function decryptMeetingFile(
  encrypted: Uint8Array,
  encryptionKey: string,
  cryptoProvider: Crypto = globalThis.crypto,
): Promise<DecryptedMeetingFile> {
  if (!isEncryptedMeetingFile(encrypted) || encrypted.length <= ENCRYPTED_FILE_MAGIC.length + GCM_IV_BYTES) {
    throw new Error("This meeting file is not a supported encrypted file.");
  }
  const key = await importMeetingKey(encryptionKey, cryptoProvider);
  const ivStart = ENCRYPTED_FILE_MAGIC.length;
  const iv = encrypted.slice(ivStart, ivStart + GCM_IV_BYTES);
  const ciphertext = encrypted.slice(ivStart + GCM_IV_BYTES);
  const plaintext = new Uint8Array(await cryptoProvider.subtle.decrypt({ name: "AES-GCM", iv }, key, ciphertext));
  if (plaintext.length < 4) throw new Error("Encrypted meeting file is incomplete.");
  const metadataLength = new DataView(plaintext.buffer, plaintext.byteOffset, plaintext.byteLength).getUint32(0);
  if (metadataLength > plaintext.length - 4) throw new Error("Encrypted meeting file metadata is invalid.");
  const metadata = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(plaintext.slice(4, 4 + metadataLength))) as {
    fileName?: unknown;
    mimeType?: unknown;
  };
  if (typeof metadata.fileName !== "string" || typeof metadata.mimeType !== "string") throw new Error("Encrypted meeting file metadata is invalid.");
  return { fileName: metadata.fileName, mimeType: metadata.mimeType, bytes: plaintext.slice(4 + metadataLength) };
}
