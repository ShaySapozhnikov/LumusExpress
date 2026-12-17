




import {Request, Response ,NextFunction} from 'express';
import passport from "./passport"; // my strategy pattern and middle man for nay auth i need in the future 
import { createUser, getUserData,UserData } from "../userService/userServiceFunctions";
import { db } from '../dbServices/mongoClient';
import { deleteSessionsForAccount } from '../dbServices/sessionRepository';
import { revokeAllDevices } from '../dbServices/deviceRepository';
import { sendEmail } from '../emailService/EmailService';
import { generateToken } from '../dbServices/tokenUtils';
import { randomInt } from 'node:crypto';
import { startSession, withoutPassword } from './session';
import { BCRYPT_COST, cleanEmail, isString, passwordProblem, safeEqual, sha256Hex } from './security';
import { rateLimit, emailKey, globalCodeSends } from './rateLimiter';


////////////////////////////////////////////////
// AuthService V1.0

//TODO#
//clean up needed later for one Concrete res back to app stick to (Boolean,Message)
// poor performance on sending token needs a shoot and forget.

// testCase for init needed

// Every handler treats req.body as untrusted: email/token/password must be strings before they get
// anywhere near a db query (an object like {"$in": [...]} would otherwise become a query operator).

////////////////////////////////////////////////


const express = require('express');


const router = express.Router();

const bcrypt = require('bcryptjs');


// per email: the JSON endpoints send emails and check codes, so one address can't be hammered
const perEmailLimit = rateLimit(10, 10 * 60 * 1000, {key: emailKey});

const badRequest = (res: Response, error: string = 'Invalid request') => res.status(400).json({success: false, message: error, error});


// OAuth failures go back to the sign-in page with a short code (the page maps it to a fixed message,
// so nobody can put their own text on our page through the URL)
const oauthFailureUrl = (code: string) => `/get-started?error=${code}`;


//////////////////////////////////////////////////////////////////////////////
// OAuth `state`: stops "login CSRF", where an attacker feeds the victim's browser the attacker's own
// callback URL and so signs the victim in to the attacker's account. A random value goes out with the
// redirect and in a short-lived cookie; the callback only continues if both match.

const OAUTH_STATE_COOKIE = 'lumus_oauth_state';
const oauthCookie = {httpOnly: true, sameSite: 'lax' as const, secure: process.env.NODE_ENV === 'production', path: '/auth'};

function beginOAuth(provider: 'google' | 'github', scope: string[]) {
    return (req: Request, res: Response, next: NextFunction) => {
        const state = generateToken();
        res.cookie(OAUTH_STATE_COOKIE, state, {...oauthCookie, maxAge: 10 * 60 * 1000});
        return passport.authenticate(provider, {scope, session: false, state})(req, res, next);
    };
}

function checkOAuthState(req: Request, res: Response, next: NextFunction) {
    const expected = req.cookies?.[OAUTH_STATE_COOKIE];
    const received = req.query.state;
    res.clearCookie(OAUTH_STATE_COOKIE, oauthCookie); // single use
    if (isString(expected) && isString(received) && expected && safeEqual(expected, received)) return next();
    return res.redirect(303, oauthFailureUrl('state_mismatch'));
}

var gmailPassportOptions = passport.authenticate('google', { session: false, failureRedirect: oauthFailureUrl('google_failed') })

var githubPassportOptions = passport.authenticate('github', { session: false, failureRedirect: oauthFailureUrl('github_failed') })

// OAuth callbacks are hit by the browser: success starts a real website session (cookie) and goes to /home,
// failure goes back to the sign-in page. No user data travels in the URL.
async function finishOAuth(req: Request, res: Response, result: { success: boolean, data?: { accountId: string } | null, error?: string }) {
    if (!result.success || !result.data) return res.redirect(303, oauthFailureUrl(result.error ?? 'sign_in_failed'));
    await startSession(req, res, result.data.accountId);
    return res.redirect(303, '/home');
}


// #todo service health test check
router.get('/ping' , (req : any,res: any) =>{
    res.send('pong from auth');

});

router.post('/emailLogin', perEmailLimit, (req: Request, res: Response, next: NextFunction) => {

  if (!isString(req.body?.email) || !isString(req.body?.password)) return badRequest(res);

  passport.authenticate('email-login', { session: false }, (err: any, user: any, info: any) => { 

    //(err: any, user: any, info: any) is the callback.

    if (err) return res.status(500).json({ success: false, error: 'Server error'});
    if (!user) return res.status(401).json({ success: false, error: info?.message ?? 'Login failed (unknown error)' });

    return res.status(200).json({ success: true, data: withoutPassword(user) });
  
})(req, res, next); // hey hand this off to passport 
});


router.post('/emailSignUp', perEmailLimit, (req:any,res:any, next:NextFunction) =>{
    if (!isString(req.body?.email) || !isString(req.body?.password)) return badRequest(res);
    const problem = passwordProblem(req.body.password);
    if (problem) return badRequest(res, problem);
    passport.authenticate('email-signup', {session: false}, (err:any, user:any, info:any) =>
    {
      
        if (err) return res.status(500).json({ success: false, error: 'Server error'});
        if (!user) return res.status(401).json({ success: false, error: info?.message ?? 'SignUp failed (unknown error)' });
        
        res.status(200).json({success: true,data: withoutPassword(user)})


    })
    
    (req,res,next);
});



//////////////////////////////////////////////////////////////////////////////
// email reset password flow needed + any token verification .

interface token_model{
    tokenID:string,
    email:string,
    token:string,
    tokenType:string
    date:Date
    attempts?:number
    expiresAt:Date   // TTL index removes the document after this
}

const MAX_TOKEN_ATTEMPTS = 5;
const CODE_LIFETIME_MS = 15 * 60 * 1000; // short, so a leaked or guessed-later code is worthless

export const ADMIN_SESSION_MS = 48 * 60 * 60 * 1000; // 48 hours

//#todo need to crate a seprate model file for all models for easy access instead of this 
// field names as stored in the AdminUsers collection
interface admin_model{
    userName:string,
    adminEmail:string,
    active: boolean
}


export interface session_model{
    userEmail:string,
    sessionType: "admin" | "defaultUser"
    sessionHash: string
    ExpiryDate: Date
}


export type tokenType = "passwordReset" | "emailVerification" | "AdminVerfication"

export type TokenStatus = {
    status: boolean,
    message: string,
    sessionHash?: string,
    email?: string   // the email stored on the token document, set when the code was valid
}






// 6 characters from A-Z0-9, from the crypto RNG (Math.random is predictable)
const CODE_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
function newCode(): string {
    let code = '';
    for (let i = 0; i < 6; i++) code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
    return code;
}

export async function GenerateNewToken(email:string,tokenType:tokenType): Promise<boolean>
{
    /////////////////////
    //IMPROVEMENTS NEEDED
    // refactor for fire and forget for emails  slowing down res time to 2.5s with all the await chains.
    /////////////////////

    if(!isString(email) || !email){return false}

    // global brake on emails sent (mail bombing / cost). Silently refuses, callers answer the same either way.
    if (globalCodeSends.isFull()) {return false}
    globalCodeSends.record();

    // for now bypass unitl i fix the db for admins as also users 
    if(tokenType !== "AdminVerfication"){
        var checkUserExists = await getUserData(email);
        if(!checkUserExists){return false};
    }

    // check if past token existed  and delete it if route gets called again 

    var pastToken = await db.collection<token_model>("tokens").findOneAndDelete({email,tokenType:tokenType})

    //needs logger for cron if fails 
    /////////////////

    const today = new Date();

    const code = newCode();

    var newToken :token_model =
    {
        // only the hash is stored, so a leaked db doesn't leak usable codes
        tokenID: crypto.randomUUID(),
        email: email,
        token: sha256Hex(code),
        tokenType:tokenType,
        date: today,
        expiresAt: new Date(today.getTime() + CODE_LIFETIME_MS),
        attempts: 0

    }


    try{

        switch(tokenType){
            // this can also eventuly needs to be cleaned up
            case tokenType = "passwordReset":
                var token = await db.collection<token_model>("tokens").insertOne(newToken);
                if(!token){return false;}
                await sendEmail(email,"password reset : Lumus",`Your verification Code: ${code}`); // needs check
                return true;
            

            case tokenType = "emailVerification":
                token = await db.collection<token_model>("tokens").insertOne(newToken);
                if(!token){return false;}
                await sendEmail(email,"Email Verification : Lumus",`Your verification Code: ${code}`); // needs check
                return true;

            case tokenType = "AdminVerfication":
                token = await db.collection<token_model>("tokens").insertOne(newToken);
                if(!token){return false;}
                await sendEmail(email,"Admin Verification : Lumus",`Your verification Code: ${code}`); // needs check
                return true;
                
            default:
                // no token type
                return false;

        }
        

    }catch(err){
        throw new Error('failed to save token and send')
    }
}

// consume = false only checks the token (used to validate a reset code before the new password is sent)
export async function checkToken(email:string, tokenType:tokenType, token:string, consume:boolean = true): Promise<TokenStatus>
{
    const rejected = (message: string): TokenStatus => ({status: false, message});
    const tokens = db.collection<token_model>("tokens");

    // anything that isn't a plain string could be a query operator, refuse before touching the db
    if (!isString(email) || !isString(tokenType) || !isString(token)) return rejected("invalid Email or Verification Code");

    const Token = await tokens.findOne({email, tokenType: tokenType})
    if(!Token){
        return rejected("invalid Email or Verification Code");
    }

    if(Date.now() > new Date(Token.date).getTime() + CODE_LIFETIME_MS){
        return rejected("Verification Code expired please Generate a new one");
    }

    // Count the attempt BEFORE comparing, atomically: parallel guesses can't squeeze past the limit,
    // because only MAX_TOKEN_ATTEMPTS increments can ever succeed.
    const counted = await tokens.findOneAndUpdate(
        {_id: Token._id, $or: [{attempts: {$exists: false}}, {attempts: {$lt: MAX_TOKEN_ATTEMPTS}}]},
        {$inc: {attempts: 1}},
        {returnDocument: "after"}
    );
    if (!counted) {
        await tokens.deleteOne({_id: Token._id});
        return rejected("Too many attempts please Generate a new Verification Code");
    }

    // codes are stored hashed, compare hash to hash in constant time
    if (Token.tokenType == tokenType && safeEqual(sha256Hex(token.trim().toUpperCase()), Token.token)){
        if (!consume) {
            // a check-only success shouldn't use up one of the wrong-guess attempts
            await tokens.updateOne({_id: Token._id}, {$inc: {attempts: -1}});
            return {status: true, message: "Token Validated", email: Token.email};
        }
        // delete-and-test in one step: if two requests race with the right code, only one gets the document
        const consumed = await tokens.findOneAndDelete({_id: Token._id, token: Token.token});
        if (!consumed) return rejected("invalid Email or Verification Code");
        return {status: true, message: "Token Validated", email: Token.email};
    }

    if ((counted.attempts ?? 0) >= MAX_TOKEN_ATTEMPTS) {
        await tokens.deleteOne({_id: Token._id});
        return rejected("Too many attempts please Generate a new Verification Code");
    }

    return rejected("invalid Email or Verification Code");
}


 // this also validates the admin username acc!
// could have been seprated mabie a fueture refactor - shay
export async function SendAuthSessionTokenAdmin(credentails:any) :Promise <TokenStatus> {
    


    const username = credentails?.username;

    const Status: TokenStatus = {
        status: false,
        message: ""
    };


    // #todo need to make this a global function later on!
    function setStatus(status:boolean,message:string){
        Status.status = status;
        Status.message = message;

    }

    if (!isString(username) || !username) {
        setStatus(false,"username is null!")
        return Status;
    }


    var validAdmin = await db.collection<admin_model>("AdminUsers").findOne({userName: username})


    //was going to fo hey admin not exists but to much info for non validated users 
    // up to interpertation later on if needed.  
    
    if(!validAdmin){setStatus(false,"Invalid admin username or password "); return Status} 
    if (!validAdmin?.adminEmail){setStatus(false,"please contact admin sevices"); return Status}




    var sendToken = await GenerateNewToken(validAdmin?.adminEmail,"AdminVerfication");

    if(!sendToken){setStatus(false,"failed to send email!"); return Status}


    setStatus(true,"success!");
    return Status
}




//#todo needs a type! for validation!
export async function validateAdminAuthSessionToken(credentails:any) :Promise<TokenStatus> {
    const Status: TokenStatus = {
        status: false,
        message: "",
        sessionHash:""
    };
    // #todo need to make this a global function later on!
    function setStatus(status:boolean,message:string,hash: string = ""){
        Status.status = status;
        Status.message = message;
        Status.sessionHash = hash;

    }
    const username = credentails?.username;
    if (!isString(username) || !username || !isString(credentails?.token)) {
        setStatus(false,"username is null!")
        return Status;
    }
    
    var validAdmin = await db.collection<admin_model>("AdminUsers").findOne({userName: username})

    if (!validAdmin?.adminEmail){setStatus(false,"email is null!");return Status;}

     // consume always for admin high risk

    var check = await checkToken(validAdmin?.adminEmail,"AdminVerfication",credentails.token,true)
    
    if(!check.status){setStatus(false,check.message);return Status;}
    

    const ExpiryDate = new Date(Date.now() + ADMIN_SESSION_MS);
    
    // the cookie gets the raw value, the db only a hash (a leaked db can't be used to log in)
    const hash = generateToken();
    
    var newSession = await db.collection<session_model>("admin_sessions").insertOne(
    {
        userEmail: validAdmin.adminEmail,
        sessionType: "admin",
        sessionHash: sha256Hex(hash),
        ExpiryDate: ExpiryDate
    });

    
    setStatus(true,"success!",hash);
    return Status
}









////////////////////////////////////////////////////////////////////////////////////////////////////////
// shared flows: the JSON routes below and the web pages (WebService) both call these

export async function resetPasswordWithToken(email:string, token:string, password:string): Promise<TokenStatus> {
    if (!isString(email) || !isString(token)) return {status: false, message: "invalid Email or Verification Code"};

    // check the password first so a too-short one doesn't burn the code
    const problem = passwordProblem(password);
    if (problem) return {status: false, message: problem};

    const data = await checkToken(email,"passwordReset",token)
    if(!data.status || !data.email){return data;}

    // always the email stored on the token, never the caller's value
    const hash = await bcrypt.hash(password, BCRYPT_COST);
    await db.collection("users").updateOne({email: data.email},{$set:{password: hash}})

    // whoever knew the old password (or had a stolen session) must be signed out everywhere
    const user = await getUserData(data.email);
    if (user) {
        await deleteSessionsForAccount(user.accountId);
        await revokeAllDevices(user.accountId); // paired Mac apps must pair again too
    }
    return data;
}

export async function verifyEmailWithToken(email:string, token:string): Promise<TokenStatus> {
    if (!isString(email) || !isString(token)) return {status: false, message: "invalid Email or Verification Code"};

    // The code is checked first, also for already verified accounts. Answering "already verified" without
    // a code would tell anyone which emails are registered. A valid code simply (re)confirms the address.
    const data = await checkToken(email, "emailVerification",token)
    if(!data.status || !data.email){return data;}

    //#bug review needed make sure that status of the update went threw or create a cron job in the future
    await db.collection("users").updateOne({email: data.email},{$set:{emailVerified: true}}) 
    return data;
}


////////////////////////////////////////////////////////////////////////////////////////////////////////
// reset flow


// Fire and forget, and always the same answer: whether the address has an account, or the mail failed,
// must not be visible to the caller (neither in the message nor in how long the request takes).
export function sendCodeQuietly(email: string, type: tokenType): void {
    GenerateNewToken(email, type).catch(err => console.error('sending code failed:', err));
}
const CODE_SENT_MESSAGE = 'If an account exists for that email, we sent a code.';

router.post('/sendResetPasswordToken', perEmailLimit, async (req:Request, res:Response)=>{
    const email = cleanEmail(req.body?.email);
    if (!email) return badRequest(res);

    sendCodeQuietly(email, "passwordReset");
    return res.status(200).json({"success": true, "message": CODE_SENT_MESSAGE});
});


// checks a reset code without using it up, so the client can confirm it before asking for a new password
router.post('/verifyResetPasswordToken', perEmailLimit, async (req:Request, res:Response) => {
    const email = cleanEmail(req.body?.email);
    if (!email || !isString(req.body?.token)) return badRequest(res);

    var data = await checkToken(email,"passwordReset",req.body.token,false)

    if(!data.status){return res.status(401).json({"success": false,"message":data.message});}

    return res.status(200).json({"success": true});
});


router.post('/resetPassword', perEmailLimit, async (req:Request, res:Response) => {
    const email = cleanEmail(req.body?.email);
    if (!email || !isString(req.body?.token) || !isString(req.body?.password)) return badRequest(res);

    var data = await resetPasswordWithToken(email,req.body.token,req.body.password)

    if(!data.status){return res.status(401).json({"success": false,"message":data.message});}

    return res.status(200).json({"success": true});
});



//////////////////////////////////////////////////////////////////////////////
//email verification

router.post('/verifyEmail', perEmailLimit, async (req:Request,res:any) =>{

    const email = cleanEmail(req.body?.email);
    if (!email || !isString(req.body?.token)) return badRequest(res);

    var data = await verifyEmailWithToken(email,req.body.token)

    if(!data.status){return res.status(401).json({"success": false,"message":data.message});}

    return res.status(200).json({"success": true});
})

router.post('/sendEmailVerificationToken', perEmailLimit, async (req:Request, res:any) =>{
    const email = cleanEmail(req.body?.email);
    if (!email) return badRequest(res);

    sendCodeQuietly(email, "emailVerification");
    return res.status(200).json({"success": true, "message": CODE_SENT_MESSAGE});

});






//////////////////////////////////////////////////////////////////////////////
//////







//google



router.get('/google', beginOAuth('google', ['email']));

router.get('/google/callback', checkOAuthState, gmailPassportOptions, async(req: Request, res: Response) => {
    return signInWithProvider(req, res, 'google');
});



//////////////////////////////////////////////////////////////////////////////
//github


router.get('/github', beginOAuth('github', ['user:email']));  // github needs this specific scope for email

router.get('/github/callback', checkOAuthState, githubPassportOptions, async (req: Request, res: Response) => {
    return signInWithProvider(req, res, 'github');
});


// shared by both callbacks: find or create the account, then start the website session
async function signInWithProvider(req: Request, res: Response, provider: 'google' | 'github') {
    const email = cleanEmail((req as any).user?.email);
    if (!email) return finishOAuth(req, res, {success: false, error: 'no_email'});

    // check if user exists 
    const user = await getUserData(email)

    //check init auth provider if its email or github use that instead avoid broken privilege escalation by 
    //broken access what if users google account gets hacked does this mean anyone with his google account 
    // can use this account conversely with github or any auth.
    if (user && user.authProvider == provider) return finishOAuth(req, res, {success: true, data: user});
    if (user) return finishOAuth(req, res, {success: false, error: 'sign_in_failed'}); // don't reveal which method the account uses

    try{
        // email is verified by the provider already (passport.ts refuses unverified ones)
        const created = await createUser({email, authProvider: provider, emailVerified: true});
        return finishOAuth(req, res, {success: true, data: created});
    }
    catch(error){
        console.error(error);
        return finishOAuth(req, res, {success: false, error: 'server_error'});
    }
}


export default router;
