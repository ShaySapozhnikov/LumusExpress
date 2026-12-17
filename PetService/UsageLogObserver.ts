////////////////////////////////////////////////
// UsageLogObserver: one log line per sync.
////////////////////////////////////////////////

import {Observer} from './Observer';
import type {ActivityReceivedEvent} from './petEvents';

export class UsageLogObserver implements Observer<ActivityReceivedEvent> {
    update(event: ActivityReceivedEvent): void {
        const totals = event.changes.reduce(
            (sum, {report}) => ({
                productive: sum.productive + report.productiveMinutes,
                distracting: sum.distracting + report.distractingMinutes,
                neutral: sum.neutral + report.neutralMinutes
            }),
            {productive: 0, distracting: 0, neutral: 0}
        );
        console.log(`[activity] account=${event.accountId} reports=${event.changes.length} ` +
            `productive=${totals.productive}m distracting=${totals.distracting}m neutral=${totals.neutral}m`);
    }
}
