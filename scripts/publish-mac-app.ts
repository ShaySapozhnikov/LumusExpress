/**
 * Publishes the Mac app disk image to Cloudflare R2 so the website's download link serves it.
 *
 *   npm run publish:mac              # uploads ../LumusMac/build/Lumus-<VERSION>.dmg (VERSION defaults to 1.0)
 *   VERSION=1.1 npm run publish:mac
 *
 * Build the image first with LumusMac/scripts/build-app.sh (same VERSION). The Mac app lives in its own
 * folder next to this project (Desktop/LumusMac); set MAC_APP_DIR to point somewhere else.
 *
 * Two copies are uploaded:
 *   downloads/Lumus-<version>.dmg   permanent, for anyone who needs an older build
 *   downloads/Lumus.dmg             "latest"; the website's /download/mac streams this one
 *
 * Uses the same R2_* variables as avatar uploads (see .env.example). Never prints them.
 */
import 'dotenv/config';
import { createHash } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3';

const REQUIRED_VARS = ['R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET'] as const;

// Version strings end up in an object key, so keep them to a safe, boring alphabet.
const VERSION_PATTERN = /^[0-9]+(\.[0-9]+){0,2}([-.][A-Za-z0-9]+)?$/;

function fail(message: string): never {
    console.error(`publish-mac-app: ${message}`);
    process.exit(1);
}

async function main(): Promise<void> {
    const missing = REQUIRED_VARS.filter((name) => !process.env[name]);
    if (missing.length > 0) fail(`missing env vars: ${missing.join(', ')}`);

    const version = process.env.VERSION ?? '1.0';
    if (!VERSION_PATTERN.test(version)) fail(`VERSION "${version}" should look like 1.0 or 1.2.3`);

    const macAppDir = process.env.MAC_APP_DIR ?? path.join(__dirname, '..', '..', 'LumusMac');
    const dmgPath = path.join(macAppDir, 'build', `Lumus-${version}.dmg`);
    if (!existsSync(dmgPath)) {
        fail(`${dmgPath} not found. Build it first: cd ${macAppDir} && VERSION=${version} ./scripts/build-app.sh`);
    }

    const body = readFileSync(dmgPath);
    const sha256 = createHash('sha256').update(body).digest('hex');

    const r2 = new S3Client({
        region: 'auto',
        endpoint: `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
        credentials: {
            accessKeyId: process.env.R2_ACCESS_KEY_ID!,
            secretAccessKey: process.env.R2_SECRET_ACCESS_KEY!,
        },
    });

    const uploads = [
        // Versioned copies never change, so browsers and CDNs may cache them for a long time.
        { key: `downloads/Lumus-${version}.dmg`, cacheControl: 'public, max-age=31536000, immutable' },
        // "Latest" is overwritten on every release, so keep its cache short.
        { key: 'downloads/Lumus.dmg', cacheControl: 'public, max-age=300' },
    ];

    for (const { key, cacheControl } of uploads) {
        await r2.send(new PutObjectCommand({
            Bucket: process.env.R2_BUCKET,
            Key: key,
            Body: body,
            ContentType: 'application/x-apple-diskimage',
            // Save as "Lumus.dmg" rather than letting the browser try to display it.
            ContentDisposition: 'attachment; filename="Lumus.dmg"',
            CacheControl: cacheControl,
            Metadata: { version, sha256 },
        }));
        console.log(`uploaded ${process.env.R2_BUCKET}/${key}`);
    }

    console.log(`version ${version}, ${(body.length / 1024).toFixed(0)} KB, sha256 ${sha256}`);
}

main().catch((err: unknown) => fail(err instanceof Error ? err.message : String(err)));
