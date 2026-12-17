////////////////////////////////////////////////

//OBSERVERS STEPS

// ActivityIngestor  1) 
// activity received 2) 
// PetHealthObserver 3) 
// UsageLogObserver  4) 
// LiveUpdateObserver 5)
////////////////////////////////////////////////

import {upsertHourlyReport} from '../dbServices/activityRepository';
import type {ParsedReport} from '../typeModels/petApiModels';
import {Subject} from './Observer';
import type {ActivityReceivedEvent, ReportChange} from './petEvents';

export class ActivityIngestor extends Subject<ActivityReceivedEvent> {

    //reports must already be validated (reportValidation.ts)

    async ingest(accountId: string, deviceId: string, reports: ParsedReport[]): Promise<void> {
        const changes: ReportChange[] = [];

        for (const report of reports) {
            const {previous} = await upsertHourlyReport({
                accountId, deviceId,
                hourStart: report.hourStart,
                productiveMinutes: report.productiveMinutes,
                distractingMinutes: report.distractingMinutes,
                neutralMinutes: report.neutralMinutes,
                distractingStreakMinutes: report.distractingStreakMinutes,
                topDistractions: report.topDistractions
            });
            changes.push({report, applied: previous?.applied ?? null});
        }

        // Every report is passed on, even an exact re send.
        if (changes.length > 0) await this.notify({accountId, deviceId, changes});
    }
}
