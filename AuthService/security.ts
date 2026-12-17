import {createHash, timingSafeEqual} from 'node:crypto';

////////////////////////////////////////////////
// Small security helpers shared by every login path (email, OAuth, admin, reset codes).
// Request bodies are untrusted JSON: a field that should be a string can arrive as an object
// like {"$ne": null} and become a NoSQL operator if it is passed to a query. Use these guards first.
////////////////////////////////////////////////

export const BCRYPT_COST = 12;
const bcrypt = require('bcryptjs');
export const MIN_PASSWORD_CHARS = 8;
export const MAX_PASSWORD_BYTES = 72; // bcrypt silently ignores everything past 72 bytes
const MAX_EMAIL_LENGTH = 254;

export const isString = (value: unknown): value is string => typeof value === 'string';

export const sha256Hex = (value: string) => createHash('sha256').update(value).digest('hex');

// constant-time comparison. Hashing first gives both sides the same length (timingSafeEqual needs that)
export function safeEqual(a: string, b: string): boolean {
    return timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest());
}

// trimmed + lowercased email, or null when it isn't a plausible email string
export function cleanEmail(value: unknown): string | null {
    if (!isString(value)) return null;
    const email = value.trim().toLowerCase();
    if (email.length > MAX_EMAIL_LENGTH || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null;
    return email;
}

// the one password rule for sign-up, reset and the JSON API. null = fine, otherwise a user facing message
export function passwordProblem(password: unknown): string | null {
    if (!isString(password)) return 'Enter a password.';
    if (password.length < MIN_PASSWORD_CHARS) return `Use at least ${MIN_PASSWORD_CHARS} characters.`;
    if (Buffer.byteLength(password, 'utf8') > MAX_PASSWORD_BYTES) return `Use at most ${MAX_PASSWORD_BYTES} bytes.`;
    return null;
}

export function escapeHtml(value: string): string {
    return value.replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c] as string));
}

// Burns the same time as a real password check. Used when the account doesn't exist (or has no password),
// so response time doesn't tell an attacker which emails are registered.
const DUMMY_HASH: string = bcrypt.hashSync('lumus-dummy-password', BCRYPT_COST);
export async function dummyPasswordCheck(password: string): Promise<void> {
    await bcrypt.compare(password, DUMMY_HASH);
}
