////////////////////////////////////////////////
// Events published by the PetService subject <MODEL>
////////////////////////////////////////////////

import type {AppliedState} from '../typeModels/lumusModels';
import type {ParsedReport} from '../typeModels/petApiModels';

// one stored report plus how much of it was already counted into health when it arrived
export interface ReportChange {
    report: ParsedReport;
    applied: AppliedState | null;
}

// published by ActivityIngestor: every report of the request (an unchanged re-send simply adds nothing)

export interface ActivityReceivedEvent {
    accountId: string;
    deviceId: string;
    changes: ReportChange[];
}

// published by PetHealthObserver when health reaches 0
export interface PetDiedEvent {
    accountId: string;
    petId: string;
    petName: string;
    diedAt: Date;
}
