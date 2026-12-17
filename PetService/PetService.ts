import {Request, Response, NextFunction} from 'express';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {findDeviceByToken, redeemPairingCode} from '../dbServices/deviceRepository';
import {getCurrentPet, savePetState} from '../dbServices/petRepository';
import type {DeviceDoc} from '../typeModels/lumusModels';
import {ActivityIngestor} from './ActivityIngestor';
import {PetHealthObserver} from './PetHealthObserver';
import {UsageLogObserver} from './UsageLogObserver';
import {hatchPet} from './petActions';
import {toPetView} from './petView';
import {rateLimit, WindowCounter} from '../AuthService/rateLimiter';
import {parseReports} from './reportValidation';
import {LiveUpdateObserver} from '../LiveService/LiveUpdateObserver';
import {liveHub} from '../LiveService/LiveHub';
import {MAD_STREAK_MINUTES, MAX_HEALTH} from './petRules';

////////////////////////////////////////////////
// PetService: the Mac app API under /api/v1 (mounted before the website, no API key).
// Auth is a Bearer device token. Responses are { success: true, data } | { success: false, error }.
// Also wires the observers onto the ActivityIngestor.
////////////////////////////////////////////////

const express = require('express');
const router = express.Router();

// observers: add new ones here, ActivityIngestor itself never changes
export const petHealthObserver = new PetHealthObserver();
export const activityIngestor = new ActivityIngestor();

activityIngestor.attach(petHealthObserver);
activityIngestor.attach(new UsageLogObserver());
// last, so the pet it pushes to open WebSockets already has the new health
activityIngestor.attach(new LiveUpdateObserver());

const ok = (res: Response, data: unknown) => res.json({success: true, data});
const fail = (res: Response, status: number, error: string) => res.status(status).json({success: false, error});

// the device is attached to res.locals by requireDevice
const deviceOf = (res: Response) => res.locals.device as DeviceDoc;

async function requireDevice(req: Request, res: Response, next: NextFunction) {
    const match = /^Bearer ([A-Za-z0-9_-]{20,100})$/.exec(req.get('Authorization') ?? '');
    const device = match && match[1] ? await findDeviceByToken(match[1]) : null;
    if (!device) return fail(res, 401, 'Invalid or missing device token.');
    res.locals.device = device;
    return next();
}

// the distraction list is a static file shared with the Mac app, read once
let distractionsJson: string | null = null;
function loadDistractions(): string {
    if (distractionsJson === null) {
        distractionsJson = readFileSync(path.join(__dirname, '../shared/distractions.json'), 'utf8');
    }
    return distractionsJson;
}


//////////////////////////////////////////////////////////////////////////////
// public routes


// The code has about a billion combinations and lives 10 minutes. 10 tries per IP per 10 minutes, plus a
// cap on ALL failed tries together, so spreading guesses over many IPs doesn't help either.
const failedPairs = new WindowCounter(300, 10 * 60 * 1000);

router.post('/devices/pair', rateLimit(10, 10 * 60 * 1000), async (req: Request, res: Response) => {
    if (failedPairs.isFull()) return fail(res, 429, 'Too many attempts, try again later.');

    const code = typeof req.body?.code === 'string' ? req.body.code.trim().toUpperCase() : '';
    const deviceName = typeof req.body?.deviceName === 'string' ? req.body.deviceName.trim() : '';

    if (!/^[A-Z2-9]{6}$/.test(code)) return fail(res, 400, 'code must be 6 characters.');
    if (deviceName.length < 1 || deviceName.length > 60) return fail(res, 400, 'deviceName must be 1 to 60 characters.');

    const paired = await redeemPairingCode(code, deviceName);
    if (!paired) {
        failedPairs.record();
        return fail(res, 400, 'That code is invalid or has expired.');
    }

    return ok(res, {deviceToken: paired.token, deviceId: paired.deviceId});
});

router.get('/distractions', (req: Request, res: Response) => {
    return res.type('application/json').send(loadDistractions());
});


//////////////////////////////////////////////////////////////////////////////
// device routes

router.use(requireDevice);

router.get('/pet', async (req: Request, res: Response) => {
    const pet = await getCurrentPet(deviceOf(res).accountId);
    if (!pet) return fail(res, 404, 'no_pet');
    return ok(res, toPetView(pet));
});

router.post('/activity', async (req: Request, res: Response) => {
    const parsed = parseReports(req.body);
    if (!parsed.ok) return fail(res, 400, parsed.error);

    const {accountId, deviceId} = deviceOf(res);
    await activityIngestor.ingest(accountId, deviceId, parsed.value);

    const pet = await getCurrentPet(accountId);
    if (!pet) return fail(res, 404, 'no_pet');
    return ok(res, toPetView(pet));
});

router.post('/pet/hatch', async (req: Request, res: Response) => {
    const result = await hatchPet(deviceOf(res).accountId, req.body?.name);
    if (!result.ok) return fail(res, result.status, result.error);
    return ok(res, toPetView(result.pet));
});


//////////////////////////////////////////////////////////////////////////////
// developer tools (the Mac app's Developer settings)

// Sets the pet's health directly; `mad` adds a full distracting streak; 0 kills it, above 0 revives it.
// A cheat, so it only exists when LUMUS_DEV_TOOLS=1 and never in production (404 otherwise, as if absent).
export const devToolsEnabled = () => process.env.LUMUS_DEV_TOOLS === '1' && process.env.NODE_ENV !== 'production';

router.post('/dev/pet', async (req: Request, res: Response) => {
    if (!devToolsEnabled()) return fail(res, 404, 'Not found.');

    const {health, mad} = req.body ?? {};
    if (typeof health !== 'number' || !Number.isFinite(health) || health < 0 || health > MAX_HEALTH) {
        return fail(res, 400, `health must be a number from 0 to ${MAX_HEALTH}.`);
    }
    if (typeof mad !== 'boolean') return fail(res, 400, 'mad must be true or false.');

    const {accountId} = deviceOf(res);
    const pet = await getCurrentPet(accountId);
    if (!pet) return fail(res, 404, 'no_pet');

    const alive = health > 0;
    await savePetState(pet.petId, {
        health,
        distractingStreakMinutes: alive && mad ? MAD_STREAK_MINUTES : 0,
        diedAt: alive ? null : (pet.diedAt ?? new Date())
    });
    liveHub.notifyPetChanged(accountId); // the website and other Macs see it at once

    const updated = await getCurrentPet(accountId);
    if (!updated) return fail(res, 404, 'no_pet');
    return ok(res, toPetView(updated));
});


// anything else under /api/v1 is a JSON 404, not the website page
router.use((req: Request, res: Response) => fail(res, 404, 'Not found.'));

// malformed JSON and the like are the client's fault; everything else is logged and hidden
router.use((err: any, req: Request, res: Response, next: NextFunction) => {
    if (err?.type === 'entity.parse.failed' || err?.type === 'entity.too.large') return fail(res, 400, 'Invalid request body.');
    if (err instanceof TypeError || err instanceof RangeError) return fail(res, 400, 'Invalid request.');
    console.error(err);
    return fail(res, 500, 'Server error.');
});

export default router;
