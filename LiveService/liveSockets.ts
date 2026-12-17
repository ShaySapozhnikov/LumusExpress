////////////////////////////////////////////////
// IMPORTANT
//
//   /live          dashboard tabs. Auth: the lumus_session cookie. The Origin must be this site,
//                  Server -> browser only: {type: 'cards', petCard, todayCard} (HTML).



//   /api/v1/live   the Mac app. Auth: "Authorization: Bearer <device token>",
//                  App -> server: {type: 'activity', id, reports}, the same reports as

//                  POST /api/v1/activity - same validation

//
//                  Server -> app: 

//                     {type: 'ack', id, ok, pet | status + error} 
//                     {type: 'pet', pet} whenever the pet changes.
//
////////////////////////////////////////////////

import type {IncomingMessage, Server} from 'node:http';

import type {Duplex} from 'node:stream'; // bideraction raw stream lets have fun here


import {WebSocket, WebSocketServer, type RawData} from 'ws';


import {findAccountIdBySessionToken} from '../dbServices/sessionRepository';

import {findDeviceByToken} from '../dbServices/deviceRepository';

import {getCurrentPet} from '../dbServices/petRepository';

import {SESSION_COOKIE, CSRF_COOKIE} from '../AuthService/session';

import {WindowCounter} from '../AuthService/rateLimiter';

import {activityIngestor} from '../PetService/PetService';

import {parseReports} from '../PetService/reportValidation';

import {toPetView} from '../PetService/petView';

import {liveHub, CLOSE_SIGNED_OUT, type LiveClient, type DeviceClient} from './LiveHub';



const WEB_PATH = '/live';

const DEVICE_PATH = '/api/v1/live';

const MAX_PAYLOAD_BYTES = 256 * 1024;  //256 KB ok this might be a little overkill but fuck optimzaion

const HEARTBEAT_MS = 30_000;                // check every 30s Note 15sec makes 90% cpu ussage your choice programer

const DEVICE_MESSAGES_PER_MINUTE = 30;       // the app sends about one a minute might: this is still overkill later fix

const DEVICE_TOKEN = /^Bearer ([A-Za-z0-9_-]{20,100})$/; //Bearer Xk9_pQ2-mN7vR4tL8wZ3aB6c YOU SHALL NOT PASSSS



export function attachLiveSockets(server: Server): void {
    // handle connections maualy i dont want an overlaod
    const wss = new WebSocketServer({noServer: true, maxPayload: MAX_PAYLOAD_BYTES});


    server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
        handleUpgrade(wss, req, socket, head).catch(err => { // hanndle http ----> websocket 
            console.error('[live] upgrade failed:', err);
            refuse(socket, 500);
        });
    });

    // ping everyone 
    // a socket that didn't answer the previous ping is abliterated from existance.
     
    // lets clean up a bit here changed to weakMap -Shay // might need a cron eventuly here not sure 
    const alive = new WeakMap<WebSocket, boolean>();


    // HEY I AM ALIVEE DONT KILL ME
    wss.on('connection', (ws: WebSocket) => {
        alive.set(ws, true);
        ws.on('pong', () => alive.set(ws, true));
    });

    const heartbeat = setInterval(() => { // every 30sec 
        for (const ws of wss.clients) { 
            if (!alive.get(ws)) { ws.terminate(); continue; }
            alive.set(ws, false);
            ws.ping();
        }
    }, HEARTBEAT_MS);

    heartbeat.unref(); // kill me 

    server.on('close', () => clearInterval(heartbeat));
}

async function handleUpgrade(wss: WebSocketServer, req: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
    const path = new URL(req.url ?? '/', 'http://localhost').pathname;

    if (path === WEB_PATH) {
        if (!isSameOrigin(req)) return refuse(socket, 403); // nice try!

        const cookies = parseCookies(req.headers.cookie); 

        const sessionToken = cookies[SESSION_COOKIE] ?? '';

        const accountId = sessionToken ? await findAccountIdBySessionToken(sessionToken) : null;

        if (!accountId) return refuse(socket, 401);  // ncie try again

        
        wss.handleUpgrade(req, socket, head, ws => {
            wss.emit('connection', ws, req); // let there be life activate the heart 
            register({kind: 'web', socket: ws, accountId, sessionToken, csrfToken: cookies[CSRF_COOKIE] ?? ''});
        });
        return;
    }

    if (path === DEVICE_PATH) {
        const token = DEVICE_TOKEN.exec(req.headers.authorization ?? '')?.[1];
        const device = token ? await findDeviceByToken(token) : null;
        if (!device || !token) return refuse(socket, 401);
        wss.handleUpgrade(req, socket, head, ws => {
            wss.emit('connection', ws, req);
            const client: DeviceClient = {kind: 'device', socket: ws, accountId: device.accountId, deviceId: device.deviceId, token};
            if (!register(client)) return;
            listenToDevice(client);
            void sendCurrentPet(client);
        });
        return;
    }

    refuse(socket, 404);
}



function register(client: LiveClient): boolean {
    if (!liveHub.add(client)) {
        client.socket.close(1013, 'Too many open connections.');
        return false;
    }
    client.socket.on('close', () => liveHub.remove(client));
    client.socket.on('error', err => console.error('[live] socket error:', err.message));
    return true;
}


//////////////////////////////////////////////////////////////////////////////
// Mac app messages

function listenToDevice(client: DeviceClient): void {
    const budget = new WindowCounter(DEVICE_MESSAGES_PER_MINUTE, 60_000);
    // one message at a time per socket, so two quick syncs can't interleave their acks
    let queue = Promise.resolve();
    client.socket.on('message', (data: RawData, isBinary: boolean) => {
        if (budget.isFull()) return client.socket.close(1008, 'Too many messages.');
        budget.record();
        queue = queue.then(() => handleDeviceMessage(client, isBinary ? null : data.toString()))
            .catch(err => {
                console.error('[live] device message failed:', err);
                send(client.socket, {type: 'error', error: 'Server error.'});
            });
    });
}

async function handleDeviceMessage(client: DeviceClient, text: string | null): Promise<void> {
    let message: unknown;
    try { message = text === null ? null : JSON.parse(text); } catch { message = null; }
    if (typeof message !== 'object' || message === null) return send(client.socket, {type: 'error', error: 'Send JSON text.'});

    const {type, id, reports} = message as {type?: unknown; id?: unknown; reports?: unknown};
    const ackId = typeof id === 'string' && id.length <= 64 ? id : null;
    if (type !== 'activity' || ackId === null) return send(client.socket, {type: 'error', error: 'Expected {type: "activity", id, reports}.'});

    // the device may have been removed since it connected
    if (!await findDeviceByToken(client.token)) return client.socket.close(CLOSE_SIGNED_OUT, 'Device removed.');

    const parsed = parseReports({reports});
    if (!parsed.ok) return send(client.socket, {type: 'ack', id: ackId, ok: false, status: 400, error: parsed.error});

    // the same path as POST /api/v1/activity; its LiveUpdateObserver pushes the result to every socket
    await activityIngestor.ingest(client.accountId, client.deviceId, parsed.value);
    const pet = await getCurrentPet(client.accountId);
    if (!pet) return send(client.socket, {type: 'ack', id: ackId, ok: false, status: 404, error: 'no_pet'});
    send(client.socket, {type: 'ack', id: ackId, ok: true, pet: toPetView(pet)});
}

async function sendCurrentPet(client: DeviceClient): Promise<void> {
    try {
        const pet = await getCurrentPet(client.accountId);
        send(client.socket, {type: 'pet', pet: pet ? toPetView(pet) : null});
    } catch (err) {
        console.error('[live] first push failed:', err);
    }
}







//////////////////////////////////////////////////////////////////////////////
// helpers

function send(socket: WebSocket, payload: unknown): void {
    if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(payload));
}

// Ends the HTTP upgrade with a plain status line; the client sees a failed handshake.
function refuse(socket: Duplex, status: 401 | 403 | 404 | 500): void {
    const text = {401: 'Unauthorized', 403: 'Forbidden', 404: 'Not Found', 500: 'Internal Server Error'}[status];
    if (socket.writable) socket.write(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    socket.destroy();
}

// Browsers always send Origin on a WebSocket handshake. It must be this site (host and port).
function isSameOrigin(req: IncomingMessage): boolean {
    const origin = req.headers.origin;
    const host = req.headers.host;
    if (!origin || !host) return false;
    try {
        return new URL(origin).host === host;
    } catch {
        return false;
    }
}



function parseCookies(header: string | undefined): Record<string, string> {
    const cookies: Record<string, string> = {};
    for (const part of (header ?? '').split(';')) {
        const index = part.indexOf('=');
        if (index < 1) continue;
        const name = part.slice(0, index).trim();
        try {
            cookies[name] = decodeURIComponent(part.slice(index + 1).trim());
        } catch {
            // a malformed cookie is simply ignored
        }
    }
    return cookies;
}
