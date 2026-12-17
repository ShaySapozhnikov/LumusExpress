
import { randomUUID } from "node:crypto";
import { db } from "./mongoClient";
import { DeviceDoc, PairingCodeDoc } from "../typeModels/lumusModels";
import {
  generatePairingCode,
  generateToken,
  isDuplicateKeyError,
  isUsableToken,
  normalizePairingCode,
  sha256Hex,
} from "./tokenUtils";

const devices = db.collection<DeviceDoc>("devices");
const pairingCodes = db.collection<PairingCodeDoc>("pairing_codes");

const PAIRING_CODE_TTL_MS = 10 * 60 * 1000;
const MAX_CODE_GENERATION_ATTEMPTS = 5;
const DEVICE_NAME_MAX_LENGTH = 100;
const DEFAULT_DEVICE_NAME = "Mac";

export async function createPairingCode(accountId: string): Promise<{ code: string; expiresAt: Date }> {
  if (typeof accountId !== "string" || accountId.length === 0) {
    throw new TypeError("createPairingCode: accountId must be a non-empty string");
  }
  const expiresAt = new Date(Date.now() + PAIRING_CODE_TTL_MS);

  //hash
  for (let attempt = 0; attempt < MAX_CODE_GENERATION_ATTEMPTS; attempt++) {
    const code = generatePairingCode();
    try {
      await pairingCodes.insertOne({ codeHash: sha256Hex(code), accountId, expiresAt });
      return { code, expiresAt };
    } catch (error) {
      if (!isDuplicateKeyError(error)) throw error;
    }
  }
  throw new Error("createPairingCode: could not generate a unique code");
}


// single use 
export async function redeemPairingCode(
  code: string,
  deviceName: string
): Promise<{ deviceId: string; token: string } | null> {
  const normalizedCode = normalizePairingCode(code);
  if (!normalizedCode) return null;

  // expiresAt is checked here too because the TTL monitor can lag by up to a minute.
  const redeemed = await pairingCodes.findOneAndDelete({
    codeHash: sha256Hex(normalizedCode),
    expiresAt: { $gt: new Date() },
  });
  if (!redeemed) return null;

  const name = typeof deviceName === "string" && deviceName.trim().length > 0
    ? deviceName.trim().slice(0, DEVICE_NAME_MAX_LENGTH)
    : DEFAULT_DEVICE_NAME;

  const deviceId = randomUUID();
  const token = generateToken();
  const now = new Date();

  await devices.insertOne({
    deviceId,
    accountId: redeemed.accountId,
    tokenHash: sha256Hex(token),
    name,
    createdAt: now,
    lastSeenAt: now,
  });
  return { deviceId, token };
}

// chekc
export async function findDeviceByToken(token: string): Promise<DeviceDoc | null> {
  if (!isUsableToken(token)) return null;

  return devices.findOneAndUpdate(
    { tokenHash: sha256Hex(token) },
    { $set: { lastSeenAt: new Date() } },
    { returnDocument: "after", projection: { _id: 0 } }
  );
}

export async function listDevices(accountId: string): Promise<Omit<DeviceDoc, "tokenHash">[]> {
  if (typeof accountId !== "string" || accountId.length === 0) return [];

  const rows = await devices
    .find({ accountId }, { projection: { _id: 0, tokenHash: 0 } })
    .sort({ createdAt: 1 })
    .toArray();
  return rows as Omit<DeviceDoc, "tokenHash">[];
}

// only revoke their own devices.
export async function revokeDevice(accountId: string, deviceId: string): Promise<boolean> {
  if (typeof accountId !== "string" || accountId.length === 0) return false;
  if (typeof deviceId !== "string" || deviceId.length === 0) return false;

  const result = await devices.deleteOne({ accountId, deviceId });
  return result.deletedCount === 1;
}

/// Used after a password reset a bit harsh 
export async function revokeAllDevices(accountId: string): Promise<number> {
  if (typeof accountId !== "string" || accountId.length === 0) return 0;
  const result = await devices.deleteMany({ accountId });
  return result.deletedCount;
}
