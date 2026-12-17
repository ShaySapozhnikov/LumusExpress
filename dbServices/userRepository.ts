/**
 * Profile reads and writes on the existing `users` collection.
 *
 * Every read here uses a projection that excludes `password` (and the internal _id), so the
 * hash can never leak through these functions. Login code that needs the hash keeps using
 * its own lookup in userService.
 */
import { db } from "./mongoClient";
import { PublicUser } from "../typeModels/lumusModels";

const users = db.collection("users");

// Exclusion projection: everything except the password hash and _id.
const PUBLIC_USER_PROJECTION = { password: 0, _id: 0 } as const;

const DISPLAY_NAME_MAX_LENGTH = 50;
const AVATAR_KEY_MAX_LENGTH = 300;

function assertAccountId(accountId: unknown): asserts accountId is string {
  if (typeof accountId !== "string" || accountId.length === 0) {
    throw new TypeError("accountId must be a non-empty string");
  }
}

export async function findUserByAccountId(accountId: string): Promise<PublicUser | null> {
  assertAccountId(accountId);
  const user = await users.findOne({ accountId }, { projection: PUBLIC_USER_PROJECTION });
  return user as PublicUser | null;
}

/**
 * Updates only the fields that are present in `changes`.
 * avatarKey === null removes the field; avatarKey === undefined leaves it untouched.
 * Throws on invalid values so callers cannot store junk; returns null if the user is unknown.
 */
export async function updateProfile(
  accountId: string,
  changes: { displayName?: string; avatarKey?: string | null }
): Promise<PublicUser | null> {
  assertAccountId(accountId);

  const fieldsToSet: Record<string, string> = {};
  const fieldsToUnset: Record<string, ""> = {};

  if (changes.displayName !== undefined) {
    if (typeof changes.displayName !== "string") {
      throw new TypeError("displayName must be a string");
    }
    const displayName = changes.displayName.trim();
    if (displayName.length < 1 || displayName.length > DISPLAY_NAME_MAX_LENGTH) {
      throw new RangeError(`displayName must be 1-${DISPLAY_NAME_MAX_LENGTH} characters`);
    }
    fieldsToSet.displayName = displayName;
  }

  if (changes.avatarKey === null) {
    fieldsToUnset.avatarKey = "";
  } else if (changes.avatarKey !== undefined) {
    if (typeof changes.avatarKey !== "string" || changes.avatarKey.length === 0 ||
        changes.avatarKey.length > AVATAR_KEY_MAX_LENGTH) {
      throw new TypeError("avatarKey must be a non-empty string or null");
    }
    fieldsToSet.avatarKey = changes.avatarKey;
  }

  const update: { $set?: Record<string, string>; $unset?: Record<string, ""> } = {};
  if (Object.keys(fieldsToSet).length > 0) update.$set = fieldsToSet;
  if (Object.keys(fieldsToUnset).length > 0) update.$unset = fieldsToUnset;

  // Nothing to change: Mongo rejects an empty update document, so just read.
  if (!update.$set && !update.$unset) return findUserByAccountId(accountId);

  const updated = await users.findOneAndUpdate({ accountId }, update, {
    returnDocument: "after",
    projection: PUBLIC_USER_PROJECTION,
  });
  return updated as PublicUser | null;
}
