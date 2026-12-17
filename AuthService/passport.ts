
require('dotenv').config();
const bcrypt = require('bcryptjs');
// middleware so i don't need to create a new custom middleware for every auth callbacks
import passport from "passport";
import { Strategy as LocalStrategy } from "passport-local";
import { createUser, getUserData } from "../userService/userServiceFunctions";
import { cleanEmail, dummyPasswordCheck, isString, passwordProblem } from "./security";
import { globalFailedLogins } from "./rateLimiter";

const GENERIC_LOGIN_FAILURE = "Invalid email or password.";





var GoogleStrategy = require( 'passport-google-oauth2' ).Strategy;

var GithubStrategy = require('passport-github').Strategy;





passport.use(new GithubStrategy(
  {
    clientID: process.env.GITHUB_CLIENT_ID,
    clientSecret: process.env.GITHUB_CLIENT_SECRET,
    callbackURL: process.env.GITHUB_CALLBACK_URL,

  },
  async function(accessToken:any, refreshToken:any, profile:any, done:any){
    // fuck you github // had to read docs 
    //   curl -L \
    // -H "Accept: application/vnd.github+json" \
    // -H "Authorization: Bearer <YOUR-TOKEN>" \
    // -H "X-GitHub-Api-Version: 2026-03-10" \
    // https://api.github.com/user/emails

    //translated to a fetch 
    try{
      const emailsResponse = await fetch("https://api.github.com/user/emails",
        {
          headers:{
            Accept: "application/vnd.github+json",
            Authorization: `Bearer ${accessToken}`
            // don't need version.
          }
        }
      );
      if (!emailsResponse.ok) return done(null, false);

      const emails = await emailsResponse.json();
      if (!Array.isArray(emails)) return done(null, false);

      // only a primary AND verified address counts: GitHub lets people add emails they don't own
      // (unverified), and trusting one would let them take over that person's account here
      const primary = emails.find((e:any) => e?.primary === true && e?.verified === true);
      const email = cleanEmail(primary?.email);
      if (!email) return done(null, false);

      profile.email = email;
    }catch(err){
      return done(err)
    }
    return done(null,profile);

  }

));


passport.use(new GoogleStrategy({
    
    clientID: process.env.GOOGLE_CLIENT_ID,
    clientSecret: process.env.GOOGLE_CLIENT_SECRET,
    callbackURL: process.env.GOOGLE_CALLBACK_URL, // this need to be changed once in prod
  },

  function (accessToken:any, refreshToken:any, profile:any, done:any) {
    


    // we don't need accessToken or refreshToken as ill be handling sessions in a custom way in my 
    // frontend cookie way i don't want to rely on third party sessions.
    // i wish i could just remove them but it breaks the methods order for the other parameter.

    // refuse addresses Google hasn't verified, and always lowercase so one person can't end up with two accounts
    const email = cleanEmail(profile?.email);
    const verified = profile?.email_verified === true || profile?.email_verified === 'true';
    if (!email || !verified) return done(null, false);

    profile.email = email;
    return done(null, profile);
  }
  
));


//The available options are local Strategy:
//docs https://github.com/jaredhanson/passport-local

//usernameField - Optional, defaults to 'username'
//passwordField - Optional, defaults to 'password'



// passport-local hands us whatever is in the request body, so objects must be refused here
passport.use('email-signup', new LocalStrategy(
  {
    usernameField: "email" 

  },
  
  // cb = (err,profile,:any)

  async function(rawEmail:string, password:string, cb) {
    try{
      const email = cleanEmail(rawEmail);
      if (!email) return cb(null, false, {message: "Enter a valid email address."});
      const problem = passwordProblem(password);
      if (problem) return cb(null, false, {message: problem});

      var existingUser = await getUserData(email);
      if (existingUser){return cb(null, false, {message: "account already Exists with this email address"})}

      var newUser = await createUser({email:email,password:password,authProvider:"email", emailVerified:false});

      if (!newUser){return cb(null, false, {message: "failed to create account"})}
      return cb(null,newUser);

    }catch(err){
      return cb(err)
    }

}));


passport.use('email-login', new LocalStrategy(
  {
    usernameField: "email"

  },

  async function (rawEmail:string,password:string, cb) {
    // one message for every failure: wrong password, unknown email, or an account that has no password
    // (OAuth). Different messages would tell an attacker which emails are registered and how.
    const failed = () => { globalFailedLogins.record(); return cb(null, false, {message: GENERIC_LOGIN_FAILURE}); };

    try{
      // global brake over all IPs and emails; stops a distributed password-guessing run (and saves bcrypt CPU)
      if (globalFailedLogins.isFull()) return cb(null, false, {message: 'Too many sign-in attempts. Please try again in a few minutes.'});

      const email = cleanEmail(rawEmail);
      if (!email || !isString(password)) return failed();

      var User = await getUserData(email);

      // always spend the time of a real bcrypt check, so response time doesn't reveal who has an account
      if (!User || !isString(User.password)) {
        await dummyPasswordCheck(password);
        return failed();
      }

      const ismatch = await bcrypt.compare(password,User.password);
      if (!ismatch) return failed();

      // catch this in app and redirect user to acc email verification!
      // if cb == "NotVerified" ==> redirect to /verifyAccount
      // (only after the password was right, so this can't be used to probe for unverified accounts)
      if(!User.emailVerified){return cb(null,false,{message:"NotVerified"})} 

      return cb(null,User);

    }catch(err){
      return cb(err);
    }
  }

));








export default passport;
