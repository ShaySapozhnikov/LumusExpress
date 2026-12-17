import {S3Client, PutObjectCommand, DeleteObjectCommand, GetObjectCommand} from '@aws-sdk/client-s3';
// cloudFlare built in storage helper functions!

import {Readable} from 'node:stream';
import {randomBytes} from 'node:crypto';

// helps with file parsing no way i am doing from scratch again
import multer from 'multer';




////////////////////////////////////////////////


// StorageService: V1.0.0 
// avatar images in Cloudflare R2 + S3 compatible if needed migration etc etc tec.


//  R2 env check avatarsEnabled() === false);

// IMPORTANT lazy clean up :  nothing here runs at import time, so the server still starts.
////////////////////////////////////////////////


export const MAX_AVATAR_BYTES = 2 * 1024 * 1024; //2MB MAX!

export type ImageType = {ext: 'png' | 'jpg' | 'webp'; contentType: string}; // allowed types 


const R2_VARS = ['R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET', 'R2_PUBLIC_BASE_URL'] as const;



export function avatarsEnabled(): boolean { // helper check
    return R2_VARS.every(name => Boolean(process.env[name]));
}



// stolen from cloud flare docs

// built on first use so a missing config can't break startup
let client: S3Client | null = null;
function r2(): S3Client {
    if (!client) {
        client = new S3Client({
            region: 'auto',
            endpoint: `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
            credentials: {
                accessKeyId: process.env.R2_ACCESS_KEY_ID as string,
                secretAccessKey: process.env.R2_SECRET_ACCESS_KEY as string
            }
        });
    }
    return client;
}





// public URL of a stored avatar, or null when there is none (the UI then shows initials)
export function avatarUrl(avatarKey: string | undefined | null): string | null {
    const base = process.env.R2_PUBLIC_BASE_URL;
    if (!avatarKey || !base) return null;
    return `${base.replace(/\/+$/, '')}/${avatarKey}`; // https://cdn.lumus.app/avatars/12/a.png etc 
}


//////////////////////////////////////////////////////////////////////////////
// upload parsing

// nothing touches the disk and oversized uploads are cut off early. // midle ware for req.file.buffer
export const avatarUpload = multer({
    storage: multer.memoryStorage(),
    limits: {fileSize: MAX_AVATAR_BYTES, files: 1, fields: 5}
}).single('avatar');



// this is duplicayed code might fix later 

export function detectImageType(buffer: Buffer): ImageType | null {
    const startsWith = (bytes: number[], offset = 0) => bytes.every((b, i) => buffer[offset + i] === b);

    if (startsWith([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return {ext: 'png', contentType: 'image/png'};
    if (startsWith([0xff, 0xd8, 0xff])) return {ext: 'jpg', contentType: 'image/jpeg'};
    // webp: "RIFF" <size> "WEBP"
    if (startsWith([0x52, 0x49, 0x46, 0x46]) && startsWith([0x57, 0x45, 0x42, 0x50], 8)) return {ext: 'webp', contentType: 'image/webp'};
    return null;
}


//////////////////////////////////////////////////////////////////////////////
// r2 operations


//defeats caching of the old picture
export async function uploadAvatar(accountId: string, buffer: Buffer, type: ImageType): Promise<string> {
    const key = `avatars/${accountId}/${randomBytes(12).toString('hex')}.${type.ext}`;
    await r2().send(new PutObjectCommand({
        Bucket: process.env.R2_BUCKET,
        Key: key,
        Body: buffer,
        ContentType: type.contentType,
        CacheControl: 'public, max-age=31536000, immutable'
    }));
    return key; //avatars/6756f1c2a9e4b3d2c1f0a987/3f9a1c7e2b4d8a6f0e5c1b2d.png
}


export async function deleteAvatar(accountId: string, key: string | undefined | null): Promise<void> {
    if (!key || !key.startsWith(`avatars/${accountId}/`) || !avatarsEnabled()) return;
    try {
        await r2().send(new DeleteObjectCommand({Bucket: process.env.R2_BUCKET, Key: key}));
    } catch (err) {
        console.error('failed to delete old avatar:', err);
    }
}


//////////////////////////////////////////////////////////////////////////////
// Mac app download

const MAC_DMG_KEY = 'downloads/Lumus.dmg';

// helllo did we set them up correctly bitch? please work etmept 6

export function downloadsEnabled(): boolean {

    return ['R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET'].every(name => Boolean(process.env[name])); 
}

export type MacDownload = {body: Readable; contentLength: number | undefined; etag: string | undefined};

// null when the image has not been published yet
export async function getMacDownload(): Promise<MacDownload | null> {
    try {
        const object = await r2().send(new GetObjectCommand({Bucket: process.env.R2_BUCKET, Key: MAC_DMG_KEY}));
        if (!object.Body) return null;
        return {body: object.Body as Readable, contentLength: object.ContentLength, etag: object.ETag};
    } catch (err: any) {
        if (err?.name === 'NoSuchKey' || err?.$metadata?.httpStatusCode === 404) return null;
        throw err;
    }
}
