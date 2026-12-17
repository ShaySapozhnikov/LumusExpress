import {Request, Response, NextFunction} from 'express';

import passport from '../AuthService/passport';

import {startSession, csrfProtection} from '../AuthService/session';

import {passwordProblem, cleanEmail, MIN_PASSWORD_CHARS} from '../AuthService/security';

import {rateLimit, emailKey} from '../AuthService/rateLimiter';

import accountPages from './AccountPages';

import {downloadsEnabled, getMacDownload} from '../StorageService/StorageService';

import {sendCodeQuietly, GenerateNewToken, checkToken, verifyEmailWithToken, resetPasswordWithToken, TokenStatus} from '../AuthService/AuthService';


////////////////////////////////////////////////
// WebService V1


// migrated from svelte to "complete 1 appliacation" 

////////////////////////////////////////////////

const express = require('express');

const path = require('path');

const router = express.Router();

// CSRF token cookie + check 
// 1) gen token helper
// 2) check input

router.use(csrfProtection); 


const CODE_LENGTH = 6;

const MIN_PASSWORD = MIN_PASSWORD_CHARS; // from AuthService handles this!



type VerificationType = 'EmailVerfication' | 'PasswordReset';

type Step = 'email' | 'code' | 'password' | 'done';




const titles: Record<VerificationType, Partial<Record<Step, string>>> = {

    EmailVerfication: {code: 'Verify your email', done: 'Email verified'},

    PasswordReset: {email: 'Forgot your password?', code: 'Check your email', password: 'Set a new password', done: 'Password updated'}

};



// Too many attempts: show the error page with 429. 
// Bot abouse spaming fix.
//Limits are per IP and per email,

// future update -black list and admin stats for frequent bots etc

const tooMany = (req: Request, res: Response) => res.status(429).render('pages/error.njk', {status: 429});
const TEN_MINUTES = 10 * 60 * 1000;


const formIpLimit = rateLimit(30, TEN_MINUTES, {onLimit: tooMany});

const formEmailLimit = rateLimit(10, TEN_MINUTES, {key: emailKey, onLimit: tooMany});



// ?error=<code>
const SIGN_IN_ERRORS: Record<string, string> = {
    google_failed: 'Google sign-in failed.',
    github_failed: 'GitHub sign-in failed.',
    no_email: 'We could not get a verified email address from that provider.',
    wrong_method: 'Please sign in using your original sign in method.',
    state_mismatch: 'That sign-in attempt expired or was not started here. Please try again.',
    server_error: 'Something went wrong. Please try again.',
    sign_in_failed: 'Sign-in failed.'
};

const SEND_FAILED = 'Could not send a code. Use "resend code" below.';

const CODE_NOTICE = (email: string) => `If an account exists for ${email}, a new code is on its way.`;



const NOTICES: Record<string, string> = {send_failed: SEND_FAILED};

//////////////////////////////////////////////////////////////////////////////
// helpers

const isEmail = (email: string) => email !== '';

// '' when it isn't a plausible email string (objects, arrays from email[]=x ... are refused, not stringified)
function normalizeEmail(value: unknown) {
    return cleanEmail(value) ?? '';
}

function asString(value: unknown) {
    return typeof value === 'string' ? value : '';
}

// the code comes in as 6 separate inputs named "code" (array) or one pasted string
function readCode(value: unknown) {
    const raw = Array.isArray(value) ? value.join('') : String(value ?? '');
    return raw.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, CODE_LENGTH);
}

function verifyEmailUrl(email: string, errorCode?: string) {
    const params = new URLSearchParams({email});
    if (errorCode) params.set('error', errorCode);
    return `/verify-email?${params}`;
}

// runs one of the passport local strategies instead of re runing each time
function authenticateLocal(strategy: string, req: Request, res: Response, next: NextFunction): Promise<{user: any, info: any}> {
    
    return new Promise((resolve, reject) => {

        passport.authenticate(strategy, {session: false}, (err: any, user: any, info: any) => {

            if (err) return reject(err);

            resolve({user, info});
            
        })(req, res, next);
    });
}

// sending an email can throw, the page should show a message instead of the 500 page
async function sendCode(email: string, type: 'emailVerification' | 'passwordReset'): Promise<boolean> {
    try {
        return await GenerateNewToken(email, type);
    } catch (err) {
        console.error(err);
        return false;
    }
}

// turns a rejected token into something the user can act on
function codeMessage(check: TokenStatus) {
    if (check.message.includes('expired')) return 'That code has expired. Request a new one.';
    if (check.message.includes('Too many')) return 'Too many attempts. Request a new code.';
    return 'That code is incorrect. Check it and try again.';
}




////////////////////////////////////////////////////////////////////////////////
//ROUTING LOGIC
//////////////////////////////////////////////////////////////////////////////


// landing page

router.get('/', (req: Request, res: Response) => {
    res.render('pages/landing.njk');
});


//////////////////////////////////////////////////////////////////////////////
// Mac app download (public: people can install before they sign up)

router.get('/download', (req: Request, res: Response) => {
    // The button links to our own /download/mac, which streams the image out of the bucket.
    return res.render('pages/download.njk', {downloadAvailable: downloadsEnabled()});
});

// Stable link to share anywhere ("lumus.app/download/mac"); always serves the latest published build.
router.get('/download/mac', async (req: Request, res: Response, next: NextFunction) => {
    if (!downloadsEnabled()) return res.redirect(303, '/download');
    try {
        const dmg = await getMacDownload();
        if (!dmg) return res.redirect(303, '/download');

        res.set({
            'Content-Type': 'application/x-apple-diskimage',
            'Content-Disposition': 'attachment; filename="Lumus.dmg"',
            'Cache-Control': 'public, max-age=300'
        });
        if (dmg.contentLength !== undefined) res.set('Content-Length', String(dmg.contentLength));
        if (dmg.etag) res.set('ETag', dmg.etag);

        dmg.body.on('error', next);
        dmg.body.pipe(res);
    } catch (err) {
        return next(err);
    }
});


//////////////////////////////////////////////////////////////////////////////
// sign in / sign up


// record type for error key string, Value + any  format = emailError: 'Required
// might be too strict for types but honestly fuck typescript so much here i might change later'

// helper func
function renderGetStarted(res: Response, status: number, data: Record<string, unknown> = {}) {
    return res.status(status).render('pages/get-started.njk', {
        mode: 'signin', email: '', formError: '', emailError: '', passwordError: '',
        ...data // shallow coppy 
    });
}

router.get('/get-started', (req: Request, res: Response) => {
    // a failed OAuth sign-in comes back here with ?error=<code>
    return renderGetStarted(
        
        res, 200, {

        
        // on user click 
        mode: req.query.mode === 'signup' ? 'signup' : 'signin',


        formError: SIGN_IN_ERRORS[asString(req.query.error)] ?? '' //?error= etc
    });
});



router.post('/get-started', formIpLimit, formEmailLimit, async (req: Request, res: Response, next: NextFunction) => {
    const mode = req.body.mode === 'signup' ? 'signup' : 'signin';

    const email = normalizeEmail(req.body.email);

    const password = asString(req.body.password);


    // re render form with error
    const invalid = (errors: Record<string, string>) => renderGetStarted(res, 400, {mode, email, ...errors}); 


    if (!isEmail(email)) return invalid({emailError: 'Enter a valid email address.'});

    if (!password) return invalid({passwordError: 'Enter your password.'});

    if (mode === 'signup') {
        const problem = passwordProblem(password);
        if (problem) return invalid({passwordError: problem});
    }

    // passport reads these off the body
    req.body.email = email;
    req.body.password = password;



    if (mode === 'signin') {

        const {user, info} = await authenticateLocal('email-login', req, res, next);

        // Account exists but the email was never confirmed: send a fresh code and finish verification
        if (info?.message === 'NotVerified') {
            const sent = await sendCode(email, 'emailVerification');
            return res.redirect(303, verifyEmailUrl(email, sent ? undefined : 'send_failed'));
        }
        if (!user) return invalid({formError: info?.message || 'Incorrect email or password.'});

        await startSession(req, res, user.accountId);
        return res.redirect(303, '/home');
    }




    const {user, info} = await authenticateLocal('email-signup', req, res, next);
    if (!user) return invalid({formError: info?.message || 'Could not create your account.'});

    // Sign-up doesn't send the code itself, so request it before showing the code screen
    const sent = await sendCode(email, 'emailVerification');
    return res.redirect(303, verifyEmailUrl(email, sent ? undefined : 'send_failed'));
});


//////////////////////////////////////////////////////////////////////////////
// code verification pages
// EmailVerfication: code -> done
// PasswordReset:    email -> code -> password -> done
// each step is a form post, the page re-renders on the next step (hidden inputs carry email/code forward)

function renderVerify(res: Response, status: number, type: VerificationType, step: Step, data: Record<string, unknown> = {}) {
    return res.status(status).render('pages/verify-code.njk', {
        type, step,
        isReset: type === 'PasswordReset',
        action: type === 'PasswordReset' ? '/forgot-password' : '/verify-email',
        title: titles[type][step],
        codeLength: CODE_LENGTH,
        minPassword: MIN_PASSWORD,
        email: '', code: '',
        formError: '', emailError: '', codeError: '', passwordError: '', confirmError: '', notice: '',
        // the code was just sent when landing on the code step, so the resend link starts on cooldown
        startCooldown: step === 'code',
        ...data
    });
}

router.get('/verify-email', (req: Request, res: Response) => {
    // Sign-up redirects here with ?email=...
    return renderVerify(res, 200, 'EmailVerfication', 'code', {
        email: normalizeEmail(req.query.email),
        formError: NOTICES[asString(req.query.error)] ?? ''
    });
});

router.post('/verify-email', formIpLimit, formEmailLimit, async (req: Request, res: Response) => {
    const email = normalizeEmail(req.body.email);
    const render = (status: number, step: Step, data: Record<string, unknown> = {}) =>
        renderVerify(res, status, 'EmailVerfication', step, {email, ...data});

    if (!isEmail(email)) return render(400, 'code', {formError: 'Enter a valid email address.', startCooldown: false});

    if (req.body.intent === 'resend') {
        sendCodeQuietly(email, 'emailVerification');
        return render(200, 'code', {notice: CODE_NOTICE(email)});
    }

    const code = readCode(req.body.code);
    if (code.length !== CODE_LENGTH) {
        return render(400, 'code', {codeError: `Please enter the complete ${CODE_LENGTH} character verification code.`, startCooldown: false});
    }

    const check = await verifyEmailWithToken(email, code);
    if (!check.status) return render(400, 'code', {codeError: codeMessage(check), startCooldown: false});

    return render(200, 'done');
});


router.get('/forgot-password', (req: Request, res: Response) => {
    return renderVerify(res, 200, 'PasswordReset', 'email', {
        email: normalizeEmail(req.query.email),
        formError: ''
    });
});

router.post('/forgot-password', formIpLimit, formEmailLimit, async (req: Request, res: Response) => {
    const email = normalizeEmail(req.body.email);
    const intent = asString(req.body.intent);
    const render = (status: number, step: Step, data: Record<string, unknown> = {}) =>
        renderVerify(res, status, 'PasswordReset', step, {email, ...data});

    if (!isEmail(email)) return render(400, 'email', {emailError: 'Enter a valid email address.'});

    // step 1 (and resend): send the code
    if (intent === 'send' || intent === 'resend') {
        // same answer whether or not the account exists (see sendCodeQuietly)
        sendCodeQuietly(email, 'passwordReset');
        return render(200, 'code', {notice: CODE_NOTICE(email)});
    }

    const code = readCode(req.body.code);
    if (code.length !== CODE_LENGTH) {
        return render(400, 'code', {codeError: `Please enter the complete ${CODE_LENGTH} character verification code.`, startCooldown: false});
    }

    // step 2: only check the code here; the reset step checks it again and uses it up
    if (intent === 'verify') {
        const check = await checkToken(email, 'passwordReset', code, false);
        if (!check.status) return render(400, 'code', {codeError: codeMessage(check), startCooldown: false});
        return render(200, 'password', {code});
    }

    // step 3: new password
    if (intent === 'reset') {
        const password = asString(req.body.password);
        const confirmPassword = asString(req.body.confirmPassword);

        const problem = passwordProblem(password);
        if (problem) return render(400, 'password', {code, passwordError: problem});
        if (password !== confirmPassword) return render(400, 'password', {code, confirmError: "Passwords don't match."});

        const check = await resetPasswordWithToken(email, code, password);
        // Wrong or expired code: send the user back to re-enter it
        if (!check.status) return render(400, 'code', {codeError: codeMessage(check), startCooldown: false});

        return render(200, 'done');
    }

    return render(400, 'email', {formError: 'Something went wrong. Please try again.'});
});


//////////////////////////////////////////////////////////////////////////////
// signed in pages (/home, /profile, /devices, /pet/hatch, /logout)

router.use(accountPages);


//////////////////////////////////////////////////////////////////////////////
// public api

router.get('/api/getImage', (req: Request, res: Response) => {
    res.set({'Access-Control-Allow-Origin': '*', 'Cache-Control': 'public, max-age=3600'});
    return res.type('image/jpeg').sendFile(path.join(__dirname, '../public/site-image.jpg'));
});

router.get('/api/getName', (req: Request, res: Response) => {
    res.set('Access-Control-Allow-Origin', '*');
    return res.json({name: 'Lumus'});
});


export default router;
