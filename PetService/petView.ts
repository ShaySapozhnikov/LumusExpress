////////////////////////////////////////////////
// Turns a stored PetDoc into what clients see (PetView for the app, readable text for the website).
////////////////////////////////////////////////

import type {PetDoc, PetView, Mood} from '../typeModels/lumusModels';
import {moodFor} from './petRules';

export function petMood(pet: PetDoc): Mood {
    return pet.diedAt ? 'dead' : moodFor(pet.health, pet.distractingStreakMinutes);
}

// alive time stops at death (spec section 2)
export function aliveSeconds(pet: PetDoc, now: Date = new Date()): number {
    const end = pet.diedAt ?? now;
    return Math.max(0, Math.floor((end.getTime() - pet.bornAt.getTime()) / 1000));
}

// The number people see. Rounding down (never up) keeps it consistent with the mood:
// 39.75 shows 39 / sad, not 40 / sad. A living pet never shows 0, because 0 means dead.
export function displayHealth(pet: PetDoc): number {
    if (pet.diedAt) return 0;
    return Math.max(1, Math.floor(pet.health));
}

export function toPetView(pet: PetDoc, now: Date = new Date()): PetView {
    return {
        petId: pet.petId,
        name: pet.name,
        // exact (2 decimals), so the Mac app continues from the same value the server has
        health: Math.round(pet.health * 100) / 100,
        mood: petMood(pet),
        bornAt: pet.bornAt.toISOString(),
        diedAt: pet.diedAt ? pet.diedAt.toISOString() : null,
        aliveSeconds: aliveSeconds(pet, now)
    };
}

const plural = (count: number, unit: string) => `${count} ${unit}${count === 1 ? '' : 's'}`;

// "3 days, 4 hours" / "2 hours, 5 minutes" / "5 minutes". Shows the two largest non-zero units.
export function formatAliveFor(seconds: number): string {
    const totalMinutes = Math.floor(Math.max(0, seconds) / 60);
    const days = Math.floor(totalMinutes / 1440);
    const hours = Math.floor((totalMinutes % 1440) / 60);
    const minutes = totalMinutes % 60;

    const parts: string[] = [];
    if (days) parts.push(plural(days, 'day'));
    if (hours) parts.push(plural(hours, 'hour'));
    if (minutes && days === 0) parts.push(plural(minutes, 'minute'));

    if (parts.length === 0) return 'less than a minute';
    return parts.join(', ');
}
