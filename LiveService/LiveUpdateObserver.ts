////////////////////////////////////////////////
// LiveUpdateObserver: pushes the pet to open WebSockets after activity arrives.  MUST Attach it AFTER
// PetHealthObserver (Subject notifies in order).
////////////////////////////////////////////////

import type {Observer} from '../PetService/Observer';
import type {ActivityReceivedEvent} from '../PetService/petEvents';
import {liveHub} from './LiveHub';

export class LiveUpdateObserver implements Observer<ActivityReceivedEvent> {
    async update(event: ActivityReceivedEvent): Promise<void> {
        await liveHub.petChanged(event.accountId); // fire and forget!
    }
}
