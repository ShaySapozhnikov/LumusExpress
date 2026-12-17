/**
 * Token and code helpers shared by the session and device repositories.
 *
 * Raw tokens are handed to the client once and never stored: the database only holds
 * their SHA-256 hex hash, so a database leak does not leak usable credentials.
 */
import { createHash, randomBytes, randomInt } from "node:crypto";

// A-Z and 2-9 without the look-alikes O, 0, I, 1 (24 letters + 8 digits = 32 symbols).
const PAIRING_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const PAIRING_CODE_LENGTH = 6;
const PAIRING_CODE_PATTERN = new RegExp(`^[${PAIRING_ALPHABET}]{${PAIRING_CODE_LENGTH}}$`);

// Generous upper bound so absurdly long input never gets hashed.
const MAX_TOKEN_LENGTH = 256;

/** 32 random bytes as base64url (43 chars). */
export function generateToken(): string {
  return randomBytes(32).toString("base64url");
}

/** SHA-256 hex digest, the only form in which tokens and codes are stored. */
export function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

/** True only for a non-empty string of sane length; guards against objects such as { "$gt": "" }. */
export function isUsableToken(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_TOKEN_LENGTH;
}

/** Uses randomInt (uniform, no modulo bias) rather than Math.random. */
export function generatePairingCode(): string {
  let code = "";
  for (let i = 0; i < PAIRING_CODE_LENGTH; i++) {
    code += PAIRING_ALPHABET[randomInt(PAIRING_ALPHABET.length)];
  }
  return code;
}

/** Users may type the code in lower case; returns null when the input cannot be a valid code. */
export function normalizePairingCode(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const code = input.trim().toUpperCase();
  return PAIRING_CODE_PATTERN.test(code) ? code : null;
}

/** MongoDB duplicate key error code. */
export function isDuplicateKeyError(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: number }).code === 11000;
}
