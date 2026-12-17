////////////////////////////////////////////////
// PetHealthObserver: applies the section 2 health rules when activity arrives and saves the pet.
// inconsistent timme fixed!
////////////////////////////////////////////////


import {compareAndSetApplied} from '../dbServices/activityRepository';
import {applyHealthDelta, getCurrentPet} from '../dbServices/petRepository';
import {Observer, Subject} from './Observer';
import type {ActivityReceivedEvent, PetDiedEvent, ReportChange} from './petEvents';
import {pendingDelta} from './petRules';

const HOUR_MS = 60 * 60 * 1000;

export class PetHealthObserver extends Subject<PetDiedEvent> implements Observer<ActivityReceivedEvent> {

    async update(event: ActivityReceivedEvent): Promise<void> {

        const pet = await getCurrentPet(event.accountId);


        if (!pet || pet.diedAt) return; // nothing to feed, a dead pet stays dead until a new egg is hatched

        // Hours that ended before this pet was born belong to an earlier pet.
        const relevant = event.changes.filter(c => c.report.hourStart.getTime() + HOUR_MS > pet.bornAt.getTime());
        if (relevant.length === 0) return;


        // 1) Apply hour by hour, oldest first, 
        // clamping 0-100 after each one. no need decimal
        // from mac app
        //  petId,
        //productiveMinutes: report.productiveMinutes,
        //distractingMinutes: report.distractingMinutes
        const oldestFirst = [...relevant].sort((a, b) => a.report.hourStart.getTime() - b.report.hourStart.getTime());
        const newest = oldestFirst[oldestFirst.length - 1] as ReportChange;

        let current = pet; 

        for (const change of oldestFirst) {

            const delta = await claimDelta(event, change, pet.petId);
            // the streak belongs to the app's newest hour; earlier hours keep the pet's current streak
            const streak = change === newest ? change.report.distractingStreakMinutes : current.distractingStreakMinutes;
            if (delta === 0 && streak === current.distractingStreakMinutes) continue;

            // atomic in the db, so two syncs at the same moment can't overwrite each other's health change
            const updated = await applyHealthDelta(pet.petId, delta, streak);
            if (!updated) return; // the pet died in between (or earlier in this batch): nothing more to apply
            current = updated;

            if (updated.diedAt) {
                await this.notify({accountId: updated.accountId, petId: updated.petId, petName: updated.name, diedAt: updated.diedAt});
                return; // later hours can't revive a dead pet
            }
        }
    }
}

// The health change this report still owes the pet, or 0 if there is none or another request claimed it first.
async function claimDelta(event: ActivityReceivedEvent, {report, applied}: ReportChange, petId: string): Promise<number> {
    const delta = pendingDelta(report, applied, petId);
    if (delta === 0) return 0;

    const won = await compareAndSetApplied(event.accountId, event.deviceId, report.hourStart, applied, {
        petId,
        productiveMinutes: report.productiveMinutes,
        distractingMinutes: report.distractingMinutes
    });
    return won ? delta : 0;
}

