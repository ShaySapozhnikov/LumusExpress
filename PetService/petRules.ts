////////////////////////////////////////////////
// The productivity rules from the spec (section 2) as pure functions: no db, no clock, no I/O.
////////////////////////////////////////////////

import type {Mood} from '../typeModels/lumusModels';

export const START_HEALTH = 80;
export const MAX_HEALTH = 100;
export const PRODUCTIVE_DELTA_PER_MINUTE = 0.25;
export const DISTRACTING_DELTA_PER_MINUTE = -1;
export const MAD_STREAK_MINUTES = 15;
export const SAD_BELOW_HEALTH = 40;
export const CONTENT_BELOW_HEALTH = 75;

export function clampHealth(health: number): number {
    return Math.min(MAX_HEALTH, Math.max(0, health));
}

// neutral and idle minutes change nothing
export function healthDeltaFor(minutes: {productiveMinutes: number; distractingMinutes: number}): number {
    return minutes.productiveMinutes * PRODUCTIVE_DELTA_PER_MINUTE
        + minutes.distractingMinutes * DISTRACTING_DELTA_PER_MINUTE;
}

//reports are idempotent i double triple checked : only the difference to the previous version of the same hour counts.

export function reportDelta(
    current: {productiveMinutes: number; distractingMinutes: number},
    previous: {productiveMinutes: number; distractingMinutes: number} | null
): number {
    return healthDeltaFor(current) - (previous ? healthDeltaFor(previous) : 0);
}


export function pendingDelta(
    current: {productiveMinutes: number; distractingMinutes: number},
    applied: {petId: string; productiveMinutes: number; distractingMinutes: number} | null,
    petId: string
): number {
    return reportDelta(current, applied && applied.petId === petId ? applied : null);
}

export function applyDelta(health: number, delta: number): number {
    return clampHealth(health + delta);
}

// first match wins, same order as the spec table
export function moodFor(health: number, distractingStreakMinutes: number): Mood {
    if (health <= 0) return 'dead';
    if (distractingStreakMinutes >= MAD_STREAK_MINUTES) return 'mad';
    if (health < SAD_BELOW_HEALTH) return 'sad';
    if (health < CONTENT_BELOW_HEALTH) return 'content';
    return 'happy';
}
