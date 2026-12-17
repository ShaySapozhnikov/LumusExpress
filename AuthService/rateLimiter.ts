import {Request, Response, NextFunction} from 'express';

////////////////////////////////////////////////
// In-memory rate limiting (fixed windows). Good enough for one server instance;
// use a shared store (Redis) before running several.
// Behind a proxy set TRUST_PROXY (see server.ts) or every client looks like the proxy's IP.
////////////////////////////////////////////////

type Entry = {count: number; resetAt: number};
const stores: Map<string, Entry>[] = [];

// Memory bounds: an attacker can invent unlimited keys (emails, IPv6 prefixes...). Keys are cut to 256
// characters and a store holds at most 100k of them; once full, unknown keys count as limited
// (failing closed beats running out of memory).
const MAX_KEY_LENGTH = 256;
const MAX_KEYS_PER_STORE = 100_000;

// one timer sweeps every limiter, so requests never pay for cleanup. unref: don't keep the process alive.
setInterval(() => {
    const now = Date.now();
    for (const store of stores) for (const [key, entry] of store) if (entry.resetAt <= now) store.delete(key);
}, 60 * 1000).unref();

// expands "2001:db8::1" to 8 groups so the first 4 (the /64) can be taken
function expandIPv6(ip: string): string[] {
    const [head = '', tail = ''] = ip.split('::');
    const headGroups = head ? head.split(':') : [];
    const tailGroups = tail ? tail.split(':') : [];
    const missing = ip.includes('::') ? 8 - headGroups.length - tailGroups.length : 0;
    return [...headGroups, ...Array(Math.max(0, missing)).fill('0'), ...tailGroups];
}

// IPv6 users can rotate through a whole /64 at will, so the key is the /64 prefix, not the single address
export function ipKey(req: Request): string {
    const ip = (req.ip ?? 'unknown').split('%')[0] ?? 'unknown';
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
    if (mapped) return mapped[1] as string;
    if (!ip.includes(':')) return ip;
    return expandIPv6(ip.toLowerCase()).slice(0, 4).join(':');
}

export type LimitOptions = {
    // what to count by. Return null to skip this limiter (e.g. the email field isn't a string)
    key?: (req: Request) => string | null;
    onLimit?: (req: Request, res: Response) => unknown;
};

const jsonLimit = (req: Request, res: Response) =>
    res.status(429).json({success: false, error: 'Too many attempts, try again later.'});

export function rateLimit(maxHits: number, windowMs: number, options: LimitOptions = {}) {
    const store = new Map<string, Entry>();
    stores.push(store);
    const keyOf = options.key ?? ipKey;
    const onLimit = options.onLimit ?? jsonLimit;

    return (req: Request, res: Response, next: NextFunction) => {
        const rawKey = keyOf(req);
        if (rawKey === null) return next();
        const key = rawKey.slice(0, MAX_KEY_LENGTH);

        const now = Date.now();
        const existing = store.get(key);
        const isNewKey = !existing || existing.resetAt <= now;
        const entry = isNewKey ? {count: 0, resetAt: now + windowMs} : existing;
        entry.count += 1;
        const storeFull = isNewKey && store.size >= MAX_KEYS_PER_STORE;
        if (!storeFull) store.set(key, entry);

        if (storeFull || entry.count > maxHits) {
            res.set('Retry-After', String(Math.ceil((entry.resetAt - now) / 1000)));
            return onLimit(req, res);
        }
        return next();
    };
}

// Key by the email field of the body. A missing or non-string email (e.g. email[]=x, or an object) goes into
// one shared bucket instead of skipping the limit.
export const emailKey = (req: Request): string =>
    typeof req.body?.email === 'string' ? `email:${req.body.email.trim().toLowerCase().slice(0, 254)}` : 'email:invalid';

// A counter for events that aren't tied to one request, e.g. all failed pairing-code guesses.
// Per-IP limits can be dodged with many IPs; this caps the total.
export class WindowCounter {
    private count = 0;
    private resetAt = 0;
    constructor(private readonly max: number, private readonly windowMs: number) {}

    private roll() {
        if (Date.now() >= this.resetAt) { this.count = 0; this.resetAt = Date.now() + this.windowMs; }
    }
    isFull(): boolean { this.roll(); return this.count >= this.max; }
    record(): void { this.roll(); this.count += 1; }
}


// Counts only FAILURES per key (e.g. username+IP) so a correct login never uses up the budget.
// Same bounds as rateLimit: capped key length and store size, swept by the shared timer.
export class FailureCounter {
    private readonly store = new Map<string, Entry>();

    constructor(private readonly max: number, private readonly windowMs: number) {
        stores.push(this.store);
    }

    isBlocked(key: string): boolean {
        const entry = this.store.get(key.slice(0, MAX_KEY_LENGTH));
        if (entry && entry.resetAt > Date.now()) return entry.count >= this.max;
        return this.store.size >= MAX_KEYS_PER_STORE; // full: unknown keys are treated as blocked
    }

    record(key: string): void {
        const k = key.slice(0, MAX_KEY_LENGTH);
        const now = Date.now();
        const existing = this.store.get(k);
        if (existing && existing.resetAt > now) { existing.count += 1; return; }
        if (this.store.size < MAX_KEYS_PER_STORE) this.store.set(k, {count: 1, resetAt: now + this.windowMs});
    }
}

// Global brakes that hold no matter how many IPs or emails an attacker rotates through.
// Trade-off: a flood can lock everyone out for a few minutes, which beats letting the flood through.
export const globalFailedLogins = new WindowCounter(500, 10 * 60 * 1000);
export const globalCodeSends = new WindowCounter(200, 10 * 60 * 1000);
