////////////////////////////////////////////////
// Field-by-field validation of the activity reports sent by the Mac app.
// Returns a fresh, trusted object: the raw request body is never passed on to the db.
////////////////////////////////////////////////

import type {ParsedReport, TopDistraction} from '../typeModels/petApiModels';

export const MAX_REPORTS_PER_REQUEST = 48;
const MAX_TOP_DISTRACTIONS = 5;
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const MAX_STREAK_MINUTES = 7 * 24 * 60;
const DOMAIN_PATTERN = /^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$/; // a host name, never a URL

export type Validated<T> = {ok: true; value: T} | {ok: false; error: string};

// a typo'd or extra field is a client bug (or probing), so say so instead of silently ignoring it
function unknownKey(obj: Record<string, unknown>, allowed: string[]): string | null {
    return Object.keys(obj).find(key => !allowed.includes(key)) ?? null;
}

const REPORT_KEYS = ['hourStart', 'productiveMinutes', 'distractingMinutes', 'neutralMinutes', 'topDistractions', 'distractingStreakMinutes'];

const fail = (error: string): {ok: false; error: string} => ({ok: false, error});

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isMinutes(value: unknown, max = 60): value is number {
    return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= max;
}

function parseHourStart(value: unknown, now: Date): Validated<Date> {
    if (typeof value !== 'string' || value.length > 40) return fail('hourStart must be an ISO date string dipshit!');

    const date = new Date(value);

    const time = date.getTime();

    if (Number.isNaN(time)) return fail('hourStart is not a valid date');

    if (time % HOUR_MS !== 0) return fail('hourStart must be UTC!');
    
    if (time > now.getTime()) return fail("if my calculations are correct, when this baby hits eighty-eight miles per hour, you're going to see some serious shit!");

    if (time < now.getTime() - MAX_AGE_MS) return fail('hourStart is older than 7 days');
    return {ok: true, value: date};
}

function parseTopDistractions(value: unknown): Validated<TopDistraction[]> {
    if (!Array.isArray(value) || value.length > MAX_TOP_DISTRACTIONS) {
        return fail(`topDistractions must be an array of at most ${MAX_TOP_DISTRACTIONS} entries`);
    }
    const result: TopDistraction[] = [];
    for (const entry of value) {
        if (!isPlainObject(entry) || unknownKey(entry, ['domain', 'minutes'])) return fail('topDistractions entries must be {domain, minutes}');
        const domain = typeof entry.domain === 'string' ? entry.domain.trim().toLowerCase() : '';
        if (!DOMAIN_PATTERN.test(domain)) return fail('topDistractions domain must be a host name');
        if (!isMinutes(entry.minutes)) return fail('topDistractions minutes must be an integer from 0 to 60');
        result.push({domain, minutes: entry.minutes});
    }
    return {ok: true, value: result};
}

function parseReport(raw: unknown, now: Date): Validated<ParsedReport> {
    if (!isPlainObject(raw)) return fail('each report must be an object');
    const extra = unknownKey(raw, REPORT_KEYS);
    if (extra) return fail(`unknown field "${extra.slice(0, 40)}" in report`);

    const hourStart = parseHourStart(raw.hourStart, now);
    if (!hourStart.ok) return hourStart;

    const {productiveMinutes, distractingMinutes, neutralMinutes, distractingStreakMinutes} = raw;
    if (!isMinutes(productiveMinutes)) return fail('productiveMinutes must be an integer from 0 to 60');
    if (!isMinutes(distractingMinutes)) return fail('distractingMinutes must be an integer from 0 to 60');
    if (!isMinutes(neutralMinutes)) return fail('neutralMinutes must be an integer from 0 to 60');
    if (productiveMinutes + distractingMinutes + neutralMinutes > 60) return fail('an hour cannot have more than 60 minutes in total');
    if (!isMinutes(distractingStreakMinutes, MAX_STREAK_MINUTES)) return fail('distractingStreakMinutes must be a non-negative integer');

    const topDistractions = parseTopDistractions(raw.topDistractions ?? []);
    if (!topDistractions.ok) return topDistractions;

    return {
        ok: true,
        value: {
            hourStart: hourStart.value,
            productiveMinutes, distractingMinutes, neutralMinutes,
            topDistractions: topDistractions.value,
            distractingStreakMinutes
        }
    };
}

// body is `{reports: ParsedReport[]}`
export function parseReports(body: unknown, now: Date = new Date()): Validated<ParsedReport[]> {
    if (!isPlainObject(body) || !Array.isArray(body.reports)) return fail('reports must be an array');
    if (unknownKey(body, ['reports'])) return fail('only "reports" is allowed in the body');
    if (body.reports.length > MAX_REPORTS_PER_REQUEST) return fail(`at most ${MAX_REPORTS_PER_REQUEST} reports per request`);

    const reports: ParsedReport[] = [];
    const seenHours = new Set<number>();
    for (const raw of body.reports) {
        const parsed = parseReport(raw, now);
        if (!parsed.ok) return parsed;
        const hour = parsed.value.hourStart.getTime();
        if (seenHours.has(hour)) return fail('two reports share the same hourStart');
        seenHours.add(hour);
        reports.push(parsed.value);
    }
    return {ok: true, value: reports};
}

export function parsePetName(value: unknown): Validated<string> {
    const name = typeof value === 'string' ? value.trim() : '';
    if (name.length < 1 || name.length > 30) return fail('name must be 1 to 30 characters');
    // control characters have no place in a name
    if (/[\u0000-\u001f\u007f]/.test(name)) return fail('name contains invalid characters');
    return {ok: true, value: name};
}
