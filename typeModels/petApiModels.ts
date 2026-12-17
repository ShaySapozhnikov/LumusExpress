////////////////////////////////////////////////
// Server-side shapes for the Mac app API. The wire types (PetView, HourlyReport, Mood) and the
// db documents live in lumusModels.ts; this is the validated, parsed form of a report.
////////////////////////////////////////////////

export interface TopDistraction {
    domain: string;
    minutes: number;
}

// an HourlyReport after validation (hourStart is already a Date). Built field by field, never from the raw body.
export interface ParsedReport {
    hourStart: Date;
    productiveMinutes: number;
    distractingMinutes: number;
    neutralMinutes: number;
    topDistractions: TopDistraction[];
    distractingStreakMinutes: number;
}
