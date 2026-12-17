/**
 * Pets (collection `pets`). Dead pets stay for history; the newest pet by bornAt is "current".
 * The health rules themselves live in the backend (PetService); this file only stores state.
 */
import { randomUUID } from "node:crypto";
import { db } from "./mongoClient";
import { PetDoc } from "../typeModels/lumusModels";
import { isDuplicateKeyError } from "./tokenUtils";

const pets = db.collection<PetDoc>("pets");

const STARTING_HEALTH = 80;
const PET_NAME_MAX_LENGTH = 50;

function assertNonEmptyString(value: unknown, label: string): asserts value is string {
  if (typeof value !== "string" || value.length === 0) {
    throw new TypeError(`${label} must be a non-empty string`);
  }
}

/** Thrown by createPet when the account already has a living pet (partial unique index). */
export class LivingPetExistsError extends Error {
  constructor(accountId: string) {
    super(`Account ${accountId} already has a living pet`);
    this.name = "LivingPetExistsError";
  }
}

export async function getCurrentPet(accountId: string): Promise<PetDoc | null> {
  assertNonEmptyString(accountId, "accountId");
  // Served by the {accountId, bornAt: -1} index.
  return pets.findOne({ accountId }, { sort: { bornAt: -1 }, projection: { _id: 0 } }); // get but the latest pet 
}

export async function createPet(accountId: string, name: string): Promise<PetDoc> {
  assertNonEmptyString(accountId, "accountId");
  assertNonEmptyString(name, "name");

  const now = new Date();
  const pet: PetDoc = {
    petId: randomUUID(),
    accountId,
    name: name.trim().slice(0, PET_NAME_MAX_LENGTH) || "Lumus",
    health: STARTING_HEALTH,
    bornAt: now,
    diedAt: null,
    distractingStreakMinutes: 0,
    updatedAt: now,
  };
  // insertOne adds _id to the object it is given, so insert a copy to return a clean PetDoc.
  try {
    await pets.insertOne({ ...pet });
  } catch (error) {
    // The unique index on living pets is what makes "one living pet" race-free.
    if (isDuplicateKeyError(error)) throw new LivingPetExistsError(accountId);
    throw error;
  }
  return pet;
}

export async function savePetState(
  petId: string,
  state: { health: number; distractingStreakMinutes: number; diedAt: Date | null }
): Promise<void> {
  assertNonEmptyString(petId, "petId");
  if (typeof state.health !== "number" || !Number.isFinite(state.health)) {
    throw new TypeError("health must be a finite number");
  }
  if (!Number.isFinite(state.distractingStreakMinutes) || state.distractingStreakMinutes < 0) {
    throw new RangeError("distractingStreakMinutes must be a non-negative number");
  }
  if (state.diedAt !== null && !(state.diedAt instanceof Date)) {
    throw new TypeError("diedAt must be a Date or null");
  }

  await pets.updateOne(
    { petId },
    {
      $set: {
        // Clamp as a last line of defence; the rules in the backend should already do this.
        health: Math.min(100, Math.max(0, state.health)),
        distractingStreakMinutes: state.distractingStreakMinutes,
        diedAt: state.diedAt,
        updatedAt: new Date(),
      },
    }
  );
}

/**
 * Atomically adds `delta` to health (clamped to 0-100), so concurrent syncs cannot overwrite
 * each other's changes. Sets diedAt to the server time when health reaches 0.
 * Only living pets match; returns the updated pet, or null if it was dead or missing.
 */
export async function applyHealthDelta(
  petId: string,
  delta: number,
  distractingStreakMinutes: number
): Promise<PetDoc | null> {
  assertNonEmptyString(petId, "petId");
  if (typeof delta !== "number" || !Number.isFinite(delta)) {
    throw new TypeError("delta must be a finite number");
  }
  if (!Number.isFinite(distractingStreakMinutes) || distractingStreakMinutes < 0) {
    throw new RangeError("distractingStreakMinutes must be a non-negative number");
  }

  // Two stages because in a single $set every expression sees the OLD document:
  // stage 1 computes the new health, stage 2 can then read it to decide on diedAt.
  return pets.findOneAndUpdate(
    { petId, diedAt: null },
    [
      {
        $set: {
          health: { $min: [100, { $max: [0, { $add: ["$health", delta] }] }] },
          distractingStreakMinutes,
          updatedAt: "$$NOW",
        },
      },
      {
        $set: {
          diedAt: { $cond: [{ $lte: ["$health", 0] }, "$$NOW", "$diedAt"] },
        },
      },
    ],
    { returnDocument: "after", projection: { _id: 0 } }
  );
}
