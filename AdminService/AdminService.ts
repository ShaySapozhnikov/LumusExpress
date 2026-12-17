import {Request, Response, NextFunction} from 'express';



////////////////////////////////////////////////
// AdminService
// for security email verfication to admin user

// #todo add server stats functions here !
// for now just haveing download basic stat file
// #todo create an admin creation service curently validates only env vars but has ability to do db cross validation!
////////////////////////////////////////////////

const express = require('express');
const path = require('path');
const fs = require('fs/promises');

const router = express.Router();

const bcrypt = require('bcryptjs');

import {db} from '../dbServices/mongoClient';

import {SendAuthSessionTokenAdmin, validateAdminAuthSessionToken, session_model, ADMIN_SESSION_MS} from "../AuthService/AuthService"
import { AdminUsers } from '../typeModels/authModels';
import { generateToken } from '../dbServices/tokenUtils';
import { escapeHtml, isString, sha256Hex, dummyPasswordCheck } from '../AuthService/security';
import { rateLimit, FailureCounter } from '../AuthService/rateLimiter';


const COOKIE_NAME = 'admin_session';


/// 1000ms in a sec
const SESSION_MS = ADMIN_SESSION_MS; // 48 hours, same as the session in the db

// Step 1 (password ok, code emailed) and step 2 (code entered) are linked by this cookie, so /admin/verify
// knows WHICH admin is verifying instead of trusting the request or an env var.
const PENDING_COOKIE = 'admin_pending';
const PENDING_MS = 10 * 60 * 1000;
const pendingCookieOptions = {...cookieOptionsBase(), maxAge: PENDING_MS};

type PendingLogin = {pendingHash: string, username: string, expiresAt: Date};
const pendingLogins = () => db.collection<PendingLogin>("admin_pending");

// the same message for every login failure, so it doesn't reveal which usernames exist
const LOGIN_FAILED = 'Invalid admin username or password';
const TEN_MINUTES = 10 * 60 * 1000;

const pageLimit = (req: Request, res: Response) => res.status(429).send('Too many attempts, try again later.');
const verifyIpLimit = rateLimit(10, TEN_MINUTES, {onLimit: pageLimit});

// Lockout counts only FAILED password attempts. Three scopes: this username from this IP (tight, so the
// real admin on another IP isn't locked out by a stranger), this IP overall, and a looser global cap per
// username against attackers who rotate IPs.
const failuresByUserAndIp = new FailureCounter(5, TEN_MINUTES);
const failuresByIp = new FailureCounter(20, TEN_MINUTES);
const failuresByUser = new FailureCounter(50, TEN_MINUTES);
const clientIp = (req: Request) => req.ip ?? 'unknown';



function cookieOptionsBase() {
    return {
        httpOnly: true,  //cant do document.cookie lol
        secure: process.env.NODE_ENV === "production", // serve the cookie threw https if logged
        sameSite: 'strict' as const, // only my site
        path: '/admin',
    };
}
const cookieOptions = cookieOptionsBase();



// cookie is stored as json {date, hash}, cookie-parser in server.ts parses it back into an object
function getAdminCookie(req: Request): {date: number, hash: string} | null {
    const value = req.cookies?.[COOKIE_NAME];
    if (!value || typeof value !== 'object') return null;

    const {date, hash} = value;
    if (typeof date !== 'number' || typeof hash !== 'string' || !hash) return null;

    return {date, hash};
}


// The session row stores only sha256(cookie value). The admin behind it must still exist and be active,
// otherwise deactivating an admin would not log them out.
async function getSessionAdmin(req: Request) {
    const cookie = getAdminCookie(req);
    if (!cookie || cookie.date < Date.now()) return null;

    const session = await db.collection<session_model>("admin_sessions").findOne({sessionHash: sha256Hex(cookie.hash), sessionType: "admin"});
    if (!session || new Date(session.ExpiryDate) < new Date()) return null;

    return db.collection<{userName: string, adminEmail: string, active: boolean}>("AdminUsers").findOne({adminEmail: session.userEmail});
}

//"guard"
async function isAdminLoggedIn(req: Request): Promise<boolean> {
    const admin = await getSessionAdmin(req);
    return admin?.active === true;
}




// send page func easy access to error updates etc /defult empty only use message for errors
async function sendPage(res: Response, file: string, message: string = "") {
    const html = await fs.readFile(path.join(__dirname, '../views', file), 'utf8');
    return res.send(html.replace('{{status}}', () => escapeHtml(message)));
}




// login + verify + logout are registered before the guard at the bottom, otherwise you'd need to be logged in to log in

// GET /admin/login: show the form (or skip it if already logged in)
router.get('/login', async (req: Request, res: Response) => {
    if (await isAdminLoggedIn(req)) return res.redirect('/admin/');
    return sendPage(res, 'admin-login.html');
});


router.get('/verify', async (req: Request, res: Response) => {
    return sendPage(res, 'admin-verify.html'); // null will just handle 
});





router.post('/adminlogin', async (req: Request, res: Response) => {

    //skips
    if (await isAdminLoggedIn(req)) return res.redirect(303, '/admin/');

    // objects like {"$ne": null} must never reach the query
    const {username, password} = req.body ?? {};
    if (!isString(username) || !isString(password) || !username || !password) return sendPage(res, 'admin-login.html', LOGIN_FAILED);

    const userKey = username.slice(0, 100);
    const ip = clientIp(req);
    if (failuresByUserAndIp.isBlocked(`${userKey}|${ip}`) || failuresByIp.isBlocked(ip) || failuresByUser.isBlocked(userKey)) {
        return pageLimit(req, res);
    }
    const fail = () => {
        failuresByUserAndIp.record(`${userKey}|${ip}`);
        failuresByIp.record(ip);
        failuresByUser.record(userKey);
        return sendPage(res, 'admin-login.html', LOGIN_FAILED);
    };

    // the stored field is `userName`; querying `username` matched nothing, so no admin could ever log in
    const validAccount = await db.collection<AdminUsers>("AdminUsers").findOne({userName: username});

    // always run bcrypt, even for unknown names, so response time doesn't reveal who is an admin
    if (!validAccount || !isString(validAccount.hashedPassword)) {
        await dummyPasswordCheck(password);
        return fail();
    }
    const ismatch = await bcrypt.compare(password, validAccount.hashedPassword);
    if (!ismatch || validAccount.active !== true) return fail();

    // password is right: email the code, then remember which admin is waiting for it.
    // Sending can throw (mail server down, EMAIL_* not set). The password was already correct,
    // so saying so reveals nothing, and it's far more useful than a 500 page.
    let sent;
    try {
        sent = await SendAuthSessionTokenAdmin({username});
    } catch (err) {
        console.error('admin login: could not email the code:', err instanceof Error ? err.message : err);
        return sendPage(res, 'admin-login.html', "Couldn't email your sign-in code. Check the server's email settings and try again.");
    }
    if (!sent.status) return sendPage(res, 'admin-login.html', LOGIN_FAILED);

    await startPendingLogin(res, username);
    return res.redirect(303, '/admin/verify');  // send them to the page 

});


async function startPendingLogin(res: Response, username: string) {
    const id = generateToken();
    await pendingLogins().deleteMany({expiresAt: {$lt: new Date()}}); // housekeeping, no TTL index needed
    await pendingLogins().insertOne({pendingHash: sha256Hex(id), username, expiresAt: new Date(Date.now() + PENDING_MS)});
    res.cookie(PENDING_COOKIE, id, pendingCookieOptions);
}

// the admin who passed the password step, or null (no cookie, expired, unknown)
async function findPendingLogin(req: Request): Promise<PendingLogin | null> {
    const id = req.cookies?.[PENDING_COOKIE];
    if (!isString(id) || !id) return null;
    const pending = await pendingLogins().findOne({pendingHash: sha256Hex(id)});
    return pending && pending.expiresAt > new Date() ? pending : null;
}







// POST /admin/verify: check the email code, create the session and set the cookie
router.post('/verify', verifyIpLimit, async (req: Request, res: Response) => {

    const pending = await findPendingLogin(req);
    if (!pending) return sendPage(res, 'admin-login.html', 'Your sign-in expired, please start again.');
    if (!isString(req.body?.token)) return sendPage(res, 'admin-verify.html', 'Enter the code from your email.');

    // the username comes from the pending record, never from the request
    const check = await validateAdminAuthSessionToken({username: pending.username, token: req.body.token});

    if (!check.status || !check.sessionHash) return sendPage(res, 'admin-verify.html', check.message);

    // the code is used up, so is the pending login
    await pendingLogins().deleteOne({pendingHash: pending.pendingHash});
    res.clearCookie(PENDING_COOKIE, cookieOptionsBase());

    // we are all good!
    res.cookie(COOKIE_NAME, {
        date: Date.now() + SESSION_MS, hash: check.sessionHash
    }, {...cookieOptions, maxAge: SESSION_MS}); 



    return res.redirect(303, '/admin/'); // can now fianly go to admin
});


router.post('/logout', async (req: Request, res: Response) => {
    // no point i think for a cookie null check 
    const cookie = getAdminCookie(req);
    // kill session
    if (cookie) await db.collection<session_model>("admin_sessions").deleteOne({sessionHash: sha256Hex(cookie.hash), sessionType: "admin"});

    res.clearCookie(COOKIE_NAME, cookieOptions);
    return res.json({success: true});
});




// middle ware for all the routes here hey please have cookie! for all req,res
router.use(async (req: Request, res: Response, next: NextFunction) => {
    if (await isAdminLoggedIn(req)) return next();
    return res.redirect('/admin/login');
});


// GET /admin/serverStats: downloads the latest server stats as a json file
// only the title and server time for now, more stats get added here later
router.get('/serverStats', (req: Request, res: Response) => {
    const now = new Date();

    const stats = {
        title: "Server Stats",
        serverDate: now.toLocaleDateString(),
        serverTime: now.toLocaleTimeString(),
        timestamp: now.toISOString()
    };

    res.attachment("serverStats.json"); // makes the browser download it instead of showing it
    return res.send(JSON.stringify(stats, null, 2)); // json // replaceing any by regez/ how many spaces beten each key:value
});


router.get('/adminLists',  async(req: Request, res: Response) =>{

    // never send the password hashes (or internal ids) out, even to a logged in admin
    const AdminList = await db.collection<AdminUsers>("AdminUsers")
        .find({}, {projection: {_id: 0, hashedPassword: 0}}).toArray(); // show the whole list of admins!

    return res.json(AdminList)

})



async function sendDashboard(res: Response, greeting: string) {
    const html = await fs.readFile(path.join(__dirname, '../views/admin/index.html'), 'utf8');
    return res.send(html.replace('{{greeting}}', () => escapeHtml(greeting)));
}


async function sendLocked(res: Response, message: string) {
    const html = await fs.readFile(path.join(__dirname, '../views/admin-locked.html'), 'utf8');
    return res.status(403).send(html.replace('{{message}}', () => escapeHtml(message)));
}


function adminUrl(admin: {userName: string, active: boolean}) {
    return `/admin/${encodeURIComponent(admin.userName)}/${admin.active === true}`;
}




// Guard condition inaase user just /  so they wouldent get {{greeting}}
router.get('/', async (req: Request, res: Response) => {
    const admin = await getSessionAdmin(req);

    // valid session but no admin behind it, show locked instead of login
    if (!admin?.active) return sendLocked(res, 'Unknown admin status, please contact the administrator.');

    return res.redirect(adminUrl(admin));
});



router.get('/:adminname{/:adminstatus}', async (req: Request, res: Response) => {
    const admin = await getSessionAdmin(req);
    if (!admin) return sendLocked(res, 'Unknown admin status, please contact the administrator.');

    //bounce to the real one cross check 
    if (req.params.adminname !== admin.userName || req.params.adminstatus !== String(admin.active === true)) {
        return res.redirect(adminUrl(admin));
    }

    if (admin.active === true) return sendDashboard(res, `Hello ${(admin.userName)}`); // html we are replaceing

    return sendLocked(res, 'Account has been deactivated, please contact the administrator.');
});



export default router;
