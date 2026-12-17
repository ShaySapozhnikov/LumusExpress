import {Request, Response, NextFunction} from 'express';
import {requireSession, verifyCsrf, endSession} from '../AuthService/session';
import {createPairingCode, listDevices, revokeDevice} from '../dbServices/deviceRepository';
import {updateProfile} from '../dbServices/userRepository';
import type {PublicUser} from '../typeModels/lumusModels';
import {hatchPet} from '../PetService/petActions';
import {dashboardData, userView} from './homeView';
import {liveHub} from '../LiveService/LiveHub';
import {avatarsEnabled, avatarUpload, detectImageType, uploadAvatar, deleteAvatar} from '../StorageService/StorageService';

////////////////////////////////////////////////
// AccountPages: the signed-in website pages (home, profile, devices, hatch, logout).
// Every route here needs a session (requireSession). CSRF is checked by the WebService router
// for all POSTs, except the multipart avatar upload which checks it after multer parsed the form.
// Template variable names follow docs/LUMUS_SPEC.md section 4.
////////////////////////////////////////////////

const express = require('express');
const router = express.Router();

const DISPLAY_NAME_MAX = 50;

const UUID_PATTERN = /^[0-9a-fA-F-]{8,64}$/;

// the session guard is the same for every route below
router.use(['/home', '/profile', '/devices', '/pet', '/logout'], requireSession);

const currentUser = (res: Response) => res.locals.currentUser as PublicUser;
const asText = (value: unknown) => (typeof value === 'string' ? value : '');

// messages for redirect-based flows live here so the URL carries a short code, not free text
const PROFILE_ERRORS: Record<string, string> = {
    avatars_disabled: 'Avatar uploads are not available right now.',
    no_file: 'Choose an image to upload.',
    too_large: 'That image is larger than 2 MB.',
    bad_type: 'Use a PNG, JPEG or WebP image.',
    upload_failed: 'Could not save your avatar. Please try again.'
};
const PROFILE_SUCCESS: Record<string, string> = {profile: 'Profile saved.', avatar: 'Avatar updated.'};


//////////////////////////////////////////////////////////////////////////////
// home + hatch

async function renderHome(res: Response, status = 200, formError = '') {
    const user = currentUser(res);
    const {pet, today} = await dashboardData(user.accountId);
    return res.status(status).render('pages/home.njk', {
        user: userView(user),
        pet,
        today,
        formError,
        csrfToken: res.locals.csrfToken
    });
}

router.get('/home', (req: Request, res: Response) => renderHome(res));

router.post('/pet/hatch', async (req: Request, res: Response) => {
    const result = await hatchPet(currentUser(res).accountId, req.body?.name);
    if (!result.ok) return renderHome(res, result.status, result.error);
    return res.redirect(303, '/home');
});


//////////////////////////////////////////////////////////////////////////////
// profile

function renderProfile(res: Response, status = 200, formError = '', formSuccess = '') {
    return res.status(status).render('pages/profile.njk', {
        user: userView(currentUser(res)),
        formError, formSuccess,
        csrfToken: res.locals.csrfToken,
        avatarsEnabled: avatarsEnabled()
    });
}

router.get('/profile', (req: Request, res: Response) => {
    const error = PROFILE_ERRORS[asText(req.query.error)] ?? '';
    const success = PROFILE_SUCCESS[asText(req.query.saved)] ?? '';
    return renderProfile(res, 200, error, success);
});

router.post('/profile', async (req: Request, res: Response) => {
    const displayName = asText(req.body?.displayName).trim();
    if (displayName.length < 1 || displayName.length > DISPLAY_NAME_MAX || /[\u0000-\u001f\u007f]/.test(displayName)) {
        return renderProfile(res, 400, `Your name must be 1 to ${DISPLAY_NAME_MAX} characters.`);
    }
    await updateProfile(currentUser(res).accountId, {displayName});
    return res.redirect(303, '/profile?saved=profile');
});

// multer errors 
function parseAvatarUpload(req: Request, res: Response, next: NextFunction) {
    avatarUpload(req, res, (err: any) => {
        if (!err) return next();
        const code = err.code === 'LIMIT_FILE_SIZE' ? 'too_large' : 'no_file';
        return res.redirect(303, `/profile?error=${code}`);
    });
}

router.post('/profile/avatar', parseAvatarUpload, verifyCsrf, async (req: Request, res: Response) => {

    if (!avatarsEnabled()) return res.redirect(303, '/profile?error=avatars_disabled');

    if (!req.file) return res.redirect(303, '/profile?error=no_file');

     // detect the real image type from its magic bytes i dont trust filename/mimetype
    const type = detectImageType(req.file.buffer);


    if (!type) return res.redirect(303, '/profile?error=bad_type');

    const user = currentUser(res);
    let newKey: string;
    try {
        newKey = await uploadAvatar(user.accountId, req.file.buffer, type);
        await updateProfile(user.accountId, {avatarKey: newKey});
    } catch (err) {
        console.error('avatar upload failed:', err);
        return res.redirect(303, '/profile?error=upload_failed');
    }

    // only after the new one is saved, so a failed upload never leaves the user without a picture
    await deleteAvatar(user.accountId, user.avatarKey);
    return res.redirect(303, '/profile?saved=avatar');
});


//////////////////////////////////////////////////////////////////////////////
// devices (connect the Mac app)

async function renderDevices(res: Response, status = 200, extra: {formError?: string; code?: {code: string; expiresAt: Date}} = {}) {
    const devices = await listDevices(currentUser(res).accountId);
    return res.status(status).render('pages/devices.njk', {
        devices: devices.map(d => ({...d, createdAt: d.createdAt.toISOString(), lastSeenAt: d.lastSeenAt.toISOString()})),
        pairingCode: extra.code?.code ?? null,
        pairingExpiresAt: extra.code ? extra.code.expiresAt.toISOString() : null,
        formError: extra.formError ?? '',
        csrfToken: res.locals.csrfToken
    });
}

router.get('/devices', (req: Request, res: Response) => renderDevices(res));

router.post('/devices/pair', async (req: Request, res: Response) => {
    const code = await createPairingCode(currentUser(res).accountId);
    return renderDevices(res, 200, {code});
});

router.post('/devices/:deviceId/revoke', async (req: Request, res: Response) => {
    const deviceId = asText(req.params.deviceId);
    const removed = UUID_PATTERN.test(deviceId) && await revokeDevice(currentUser(res).accountId, deviceId);
    if (!removed) return renderDevices(res, 404, {formError: 'That device was not found.'});
    liveHub.closeDevice(currentUser(res).accountId, deviceId);
    return res.redirect(303, '/devices');
});


//////////////////////////////////////////////////////////////////////////////
// logout

router.post('/logout', async (req: Request, res: Response) => {
    await endSession(req, res);
    return res.redirect(303, '/');
});

export default router;
