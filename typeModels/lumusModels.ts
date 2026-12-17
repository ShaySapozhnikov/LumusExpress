/**
 * Lumus data shapes, shared by dbServices (storage) and the backend (HTTP/pet logic).
 *
 * Every *Doc interface mirrors exactly what is stored in MongoDB (db `lumusExpress`).
 * PetView / HourlyReport / Mood are the wire shapes of the Mac app API (spec section 4).
 * Contract: docs/LUMUS_SPEC.md section 3.
 */

/** A user as exposed outside the database layer: never contains the password hash. */
export interface PublicUser {
  accountId: string;
  email: string;
  username: string;
  authProvider: string;
  emailVerified: boolean;
  displayName?: string;
  /** R2 object key, e.g. avatars/<accountId>/<random>.webp */
  avatarKey?: string;
  createdAt?: Date;
}

/** Website login session. Only the SHA-256 hash of the cookie token is stored. TTL on expiresAt. */
export interface SessionDoc {
  tokenHash: string;
  accountId: string;
  createdAt: Date;
  expiresAt: Date;
}

/** A paired Mac app. Only the SHA-256 hash of the device token is stored. */
export interface DeviceDoc {
  deviceId: string;
  accountId: string;
  tokenHash: string;
  name: string;
  createdAt: Date;
  lastSeenAt: Date;
}

/** Short-lived code (10 min) used to connect the Mac app. Only the hash of the code is stored. TTL on expiresAt. */
export interface PairingCodeDoc {
  codeHash: string;
  accountId: string;
  expiresAt: Date;
}

/** One pet. Dead pets are kept for history; the newest pet (by bornAt) is the current one. */
export interface PetDoc {
  petId: string;
  accountId: string;
  name: string;
  /** Float 0-100; rounded only for display. */
  health: number;
  bornAt: Date;
  diedAt: Date | null;
  distractingStreakMinutes: number;
  updatedAt: Date;
}

/** The part of a report that has been counted into a specific pet's health. */
export interface AppliedState {
  petId: string;
  productiveMinutes: number;
  distractingMinutes: number;
}

/** One report per (accountId, deviceId, hourStart). Upserting the same key replaces it. */
export interface ActivityReportDoc {
  accountId: string;
  deviceId: string;
  /** Truncated to the hour, UTC. */
  hourStart: Date;
  productiveMinutes: number;
  distractingMinutes: number;
  neutralMinutes: number;
  /** Max 5 entries, domains only, never full URLs. */
  topDistractions: { domain: string; minutes: number }[];
  /** Longest current distracting streak the app reported with this hour. */
  distractingStreakMinutes: number;
  /**
   * What has actually been added to the pet's health from this hour so far (minutes as they were then),
   * or null if nothing yet. Upserts never touch it; only compareAndSetApplied does. The health change
   * for a report is always (reported minutes - applied minutes), which makes re-sends idempotent.
   */
  applied: AppliedState | null;
  receivedAt: Date;
}

export type Mood = 'happy' | 'content' | 'sad' | 'mad' | 'dead';

/** What the Mac app receives about the pet. */
export interface PetView {
  petId: string;
  name: string;
  health: number;
  mood: Mood;
  bornAt: string;
  diedAt: string | null;
  aliveSeconds: number;
}

/** One hour of activity as sent by the Mac app. */
export interface HourlyReport {
  /** ISO string, truncated to the hour, UTC. */
  hourStart: string;
  productiveMinutes: number;
  distractingMinutes: number;
  neutralMinutes: number;
  topDistractions: { domain: string; minutes: number }[];
  distractingStreakMinutes: number;
}
