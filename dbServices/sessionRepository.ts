/**
 * Website login sessions (collection `sessions`).
 *
 * The browser cookie holds the raw token; the database holds only its SHA-256 hash.
 * Expired rows are removed by a TTL index, but that runs about once a minute, so lookups
 * also compare expiresAt themselves.
 */
import { db } from "./mongoClient";
import { SessionDoc } from "../typeModels/lumusModels";
import { generateToken, isUsableToken, sha256Hex } from "./tokenUtils";

const sessions = db.collection<SessionDoc>("sessions");

export async function createSession(
  accountId: string,
  ttlMs: number
): Promise<{ token: string; expiresAt: Date }> {
  if (typeof accountId !== "string" || accountId.length === 0) {
    throw new TypeError("createSession: accountId must be a non-empty string");
  }
  if (typeof ttlMs !== "number" || !Number.isFinite(ttlMs) || ttlMs <= 0) {
    throw new RangeError("createSession: ttlMs must be a positive number");
  }

  const token = generateToken();
  const now = new Date();
  const expiresAt = new Date(now.getTime() + ttlMs);

  await sessions.insertOne({ tokenHash: sha256Hex(token), accountId, createdAt: now, expiresAt });
  return { token, expiresAt };
}

/** Returns null for unknown, malformed or expired tokens. */
export async function findAccountIdBySessionToken(token: string): Promise<string | null> {
  if (!isUsableToken(token)) return null;

  const session = await sessions.findOne(
    { tokenHash: sha256Hex(token), expiresAt: { $gt: new Date() } },
    { projection: { _id: 0, accountId: 1 } }
  );
  return session?.accountId ?? null;
}

export async function deleteSession(token: string): Promise<void> {
  if (!isUsableToken(token)) return;
  await sessions.deleteOne({ tokenHash: sha256Hex(token) });
}

/** Signs an account out everywhere (e.g. after a password reset). */
export async function deleteSessionsForAccount(accountId: string): Promise<void> {
  if (typeof accountId !== "string" || accountId.length === 0) return;
  await sessions.deleteMany({ accountId });
}
