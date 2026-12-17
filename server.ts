

require('dotenv').config();

//services imports 

import authRoutes from './AuthService/AuthService';

import adminRoutes from './AdminService/AdminService';

import petRoutes from './PetService/PetService'; // Mac app API


import {attachLiveSockets} from './LiveService/liveSockets'; // WebSockets: live dashboard + Mac app sync

import webRoutes from './WebService/WebService'; // the Lumus website pages

import nunjucks from 'nunjucks';

const path = require('path');

import { createHash, timingSafeEqual } from 'node:crypto';

import { rateLimit } from './AuthService/rateLimiter';






///////////////////////
//middle wares 
var responseTime = require('response-time'); // for future analytics.
const cookieParser = require('cookie-parser');

import {Request,Response,NextFunction } from 'express';
import passport from './AuthService/passport';


/// api key middleware flexible due to public api routes for future users calls for modding etc 
// i want user data to be fetchable to anyone if they create a custom key for themselves (#todo)

// Refuse to boot without a real key. Before, an unset API_KEY made `undefined == undefined` true,
// so every request was let in.
const API_KEY = process.env.API_KEY;
if (typeof API_KEY !== 'string' || API_KEY.length < 10) {
    console.error('API_KEY is missing or shorter than 10 characters. Set a long random value in .env (openssl rand -hex 32).');
    process.exit(1);
}

const sha256 = (value: string) => createHash('sha256').update(value).digest();

const requireApiKey = ((req: Request, res: Response, next: NextFunction) => {
   
    // Passport // also bypass we dont need auth here thank you regex
    if (/^\/(google|github)(\/callback)?$/.test(req.path) || req.path === '/failed') return next();

    const key = req.get('API-Key');
    // hash both so the lengths match for timingSafeEqual and the comparison time leaks nothing
    if (typeof key === 'string' && timingSafeEqual(sha256(key), sha256(API_KEY))) { return next(); }
    return res.status(401).json({ "Error": "unauthorized" });
})


////////////////////////





const express = require('express');

const app = express();

const port = process.env.PORT;

// Behind a reverse proxy (Render, nginx...) set TRUST_PROXY, e.g. 1 for one proxy hop, or a subnet list.
// Use a hop count or subnet list, never `true`. Off by default: trusting X-Forwarded-For without a proxy lets clients fake their IP and dodge rate limits.
function trustProxySetting(): number | string | false {
    const value = (process.env.TRUST_PROXY ?? '').trim();
    if (!value || value === 'false') return false;
    // `true` would trust every X-Forwarded-For entry, so any client could pick the IP the limits see
    if (value === 'true') {
        console.error('TRUST_PROXY=true is not allowed. Use the number of proxy hops (e.g. 1) or a subnet list.');
        process.exit(1);
    }
    return /^\d+$/.test(value) ? Number(value) : value;
}
app.set('trust proxy', trustProxySetting());


// views/ templates (.njk), autoescape so user data can't inject html
// noCache in dev so template edits show up without a restart
nunjucks.configure(path.join(__dirname, 'views'), {
    autoescape: true,
    express: app,
    noCache: process.env.NODE_ENV !== 'production'
});
app.set('view engine', 'njk');




app.use(responseTime()); // curl -I X-Response-Time header 




app.use(express.json()); // i am not creating my own json parser lol

app.use(express.urlencoded({ extended: true })); // html form bodies etc

app.use(cookieParser()); // fills req.cookies so i dont need to make a custom parser 

app.use(passport.initialize());

app.use('/auth', requireApiKey, rateLimit(120, 10 * 60 * 1000), authRoutes) // per IP; the routes add per-email limits


app.use('/api/v1', petRoutes) // Mac app: Bearer device token, no API key, must come before webRoutes

app.use('/admin', adminRoutes) // login/logout are open, the router's guard blocks the rest of /admin


// public static files requirment tecnicly render/vercel automaticly can do this but for the sake of the requirment here u go
app.use(express.static(path.join(__dirname, 'public')));


app.use('/', webRoutes); // website pages: /, /get-started, /verify-email, /forgot-password, /home, /api/*



// 404 
app.use((req: Request, res: Response) => {
    res.status(404).render('pages/error.njk', {status: 404});
});

// 500 (and 400 for bodies that can't be parsed)
app.use((err: any, req: Request, res: Response, next: NextFunction) => {
    const badBody = err?.type === 'entity.parse.failed' || err?.type === 'entity.too.large';
    const status = badBody ? 400 : 500;
    if (!badBody) console.error(err);

    // the Mac app expects JSON, not an html page
    if (req.path.startsWith('/api/v1')) {
        return res.status(status).json({success: false, error: badBody ? 'Invalid request body.' : 'Server error.'});
    }

    res.status(status).render('pages/error.njk', {status}, (renderErr: any, html: string) => {
        // if the error page itself breaks fall back to the plain static one
        if (renderErr) return res.sendFile(path.join(__dirname, 'public/500.html'));
        res.send(html);
    });
});



//#todo create a health check for init server 
// to make sure api key is set all env values are valid and exist etc


// Express 5 passes listen errors (e.g. the port is already taken) to this callback
// instead of throwing, so without this check we'd claim to be running when we aren't.
const server = app.listen(port, (err?: Error) => {
    if (err) {
        const inUse = (err as NodeJS.ErrnoException).code === 'EADDRINUSE';
        console.error(inUse
            ? `Port ${port} is already in use. Stop the other process (lsof -nP -iTCP:${port} -sTCP:LISTEN) or set a different PORT in .env.`
            : `Lumus server failed to start: ${err.message}`);
        process.exit(1);
    }
    console.log(`Lumus server running on http://localhost:${port}`);
});
attachLiveSockets(server); // /live and /api/v1/live share the HTTP port




