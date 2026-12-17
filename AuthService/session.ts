import {Request, Response, NextFunction} from 'express';
import {timingSafeEqual} from 'node:crypto';
import {createSession, findAccountIdBySessionToken, deleteSession} from '../dbServices/sessionRepository';
import {findUserByAccountId} from '../dbServices/userRepository';
import {generateToken} from '../dbServices/tokenUtils';

////////////////////////////////////////////////
// Website sessions + CSRF V 1.0.1 (fixed)
////////////////////////////////////////////////


// set up names
export const SESSION_COOKIE = 'lumus_session'; 

export const CSRF_COOKIE = 'lumus_csrf';


const DAY_MS = 24 * 60 * 60 * 1000; //24 hours 

// thank you stack overflow for this fucking function 
function sessionTtlMs() {
    const days = Number(process.env.SESSION_TTL_DAYS); // easy cotroll 
    return (Number.isFinite(days) && days > 0 ? days : 14) * DAY_MS;
}

const isProduction = () => process.env.NODE_ENV === 'production';

// OAuth redirect back to us still carries the cookie
function cookieOptions(maxAgeMs: number) {
    return {
        httpOnly: true, 
        sameSite: 'lax' as const, // stupid null pointer typescript issue so keep it as const for now -shay
        secure: isProduction(),  // ok this is getting to prefectionist at this point 
        maxAge: maxAgeMs, 
        path: '/'};
}

// Defence in depth: nothing that leaves the server should carry the password hash
export function withoutPassword<T extends {password?: unknown}>(user: T): Omit<T, 'password'> {
    const {password, ...safe} = user;
    return safe;
}


//////////////////////////////////////////////////////////////////////////////
// session lifecycle

// creates the session in the db and sets the cookie. Callers redirect afterwards.
// A session the browser already holds is deleted first, so signing in again doesn't leave it valid.
export async function startSession(req: Request, res: Response, accountId: string): Promise<void> {
    const oldToken = req.cookies?.[SESSION_COOKIE];
    if (typeof oldToken === 'string' && oldToken) await deleteSession(oldToken);

    const ttl = sessionTtlMs();
    const {token} = await createSession(accountId, ttl);
    res.cookie(SESSION_COOKIE, token, cookieOptions(ttl));
}

export async function endSession(req: Request, res: Response): Promise<void> {
    const token = req.cookies?.[SESSION_COOKIE];
    if (typeof token === 'string' && token) await deleteSession(token);
    res.clearCookie(SESSION_COOKIE, {path: '/'});
}

// Guards the signed-in pages. Loads the account into res.locals.currentUser (a PublicUser, no password).
export async function requireSession(req: Request, res: Response, next: NextFunction) {
    const token = req.cookies?.[SESSION_COOKIE];
    const accountId = typeof token === 'string' && token ? await findAccountIdBySessionToken(token) : null;
    const user = accountId ? await findUserByAccountId(accountId) : null;

    if (!user) {
        res.clearCookie(SESSION_COOKIE, {path: '/'});
        return res.redirect(303, '/get-started');
    }

    res.locals.currentUser = user;
    return next();
}


//////////////////////////////////////////////////////////////////////////////
// CSRF (double-submit cookie)







// compares in constant time thread safe using time safe equal.

function tokensMatch(a: unknown, b: unknown): boolean {

    if (typeof a !== 'string' || typeof b !== 'string' || !a || a.length !== b.length) return false;

    return timingSafeEqual(Buffer.from(a), Buffer.from(b));
}





 // ONLY ROUTE FOR UPLOADS YOU SHALL NOT PASSSSSS!
 //Every other multipart POST is refused here
const MULTIPART_ALLOWED_PATHS = new Set(['/profile/avatar']);

export function verifyCsrf(req: Request, res: Response, next: NextFunction) {
    if (tokensMatch(req.body?._csrf, req.cookies?.[CSRF_COOKIE])) return next(); // continue the rest!
    return res.status(403).render('pages/error.njk', {status: 403}); // ya nice try buddy!
}





export function csrfProtection(req: Request, res: Response, next: NextFunction) {
    
    let token = req.cookies?.[CSRF_COOKIE]; // cookie check


    //genrate 
    if (typeof token !== 'string' || !token) {

        token = generateToken();


        req.cookies = {

            // key: value  format!
        

            ...req.cookies, [CSRF_COOKIE]: token
        
        }; // so verify below sees a fresh token too


        res.cookie(CSRF_COOKIE, token, cookieOptions(sessionTtlMs()));

    }


    res.locals.csrfToken = token;

    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();

    if (req.is('multipart/form-data')) {
        if (MULTIPART_ALLOWED_PATHS.has(req.path)) return next();
        return res.status(403).render('pages/error.njk', {status: 403});
    }
    return verifyCsrf(req, res, next);
}
