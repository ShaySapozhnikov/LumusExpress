# Lumus Express: API

How to call the server, for the Mac app, API clients and the website. Diagrams are in [UML.md](UML.md).

- **Production:** `https://lumus-express-backend.vercel.app`
- **Local:** `http://localhost:<PORT>`

## Contents

- [Authentication](#authentication)
- [Errors](#errors)
- [Rate limits](#rate-limits)
- [Mac app API: `/api/v1`](#mac-app-api-apiv1)
- [WebSockets](#websockets)
- [Auth API: `/auth`](#auth-api-auth)
- [Public API: `/api`](#public-api-api)
- [Website routes](#website-routes)
- [Admin routes: `/admin`](#admin-routes-admin)

## Authentication

| Area | How to authenticate |
|---|---|
| `/api/v1/*` | `Authorization: Bearer <deviceToken>`, except `devices/pair` and `distractions` |
| `/auth/*` | `API-Key: <API_KEY>` header, except the Google and GitHub browser routes |
| `/api/getName`, `/api/getImage` | None |
| Website pages | `lumus_session` cookie. Every POST also needs the `_csrf` form field |
| `/admin/*` | `admin_session` cookie |
| `/live` | `lumus_session` cookie and a same-site `Origin` |
| `/api/v1/live` | `Authorization: Bearer <deviceToken>` |

The server will not start if `API_KEY` is shorter than 10 characters. Use a long random one (`openssl rand -hex 32`),
and keep it on a server: never put it in browser or app code.

## Errors

Each area has its own error format:

| Area | Body |
|---|---|
| `/api/v1` | `{"success": false, "error": "..."}` |
| `/auth`, missing or wrong API key | `{"Error": "unauthorized"}` |
| `/auth`, invalid input (400) | `{"success": false, "message": "...", "error": "..."}` |
| `/auth`, sign-in or sign-up failed (401) | `{"success": false, "error": "..."}` |
| `/auth`, wrong code (401) | `{"success": false, "message": "..."}` |
| Rate limited (429) | `{"success": false, "error": "Too many attempts, try again later."}` |
| Everything else | An HTML error page |

A body that is not valid JSON, or is over 100 KB, returns 400. That is JSON under `/api/v1` and an HTML page elsewhere, including `/auth`.

## Rate limits

Limits are counted in memory, per server instance. Per-IP and per-email 429 responses include `Retry-After` in seconds,
except on admin login.

| What | Limit |
|---|---|
| All of `/auth` | 120 per 10 min per IP |
| `/auth` POST routes, counted together | 10 per 10 min per email |
| `POST /api/v1/devices/pair` | 10 per 10 min per IP, and 300 failed codes per 10 min overall |
| Website sign-in, verify and reset forms, counted together | 30 per 10 min per IP, 10 per 10 min per email |
| Failed email sign-ins | 500 per 10 min overall |
| Emailed codes | 200 per 10 min overall |
| Failed admin logins, per 10 min | 5 per user and IP, 20 per IP, 50 per user |
| `POST /admin/verify` | 10 per 10 min per IP |
| `/api/v1/live` messages | 30 per min per socket |
| Open WebSockets | 20 per account |

---

## Mac app API: `/api/v1`

Successful responses are `{"success": true, "data": ...}`, except `GET /distractions`.

| Method | Path | Token | Purpose |
|---|---|---|---|
| POST | `/api/v1/devices/pair` | No | Swap a pairing code for a device token |
| GET | `/api/v1/distractions` | No | Get the app and domain categories |
| GET | `/api/v1/pet` | Yes | Get the current pet |
| POST | `/api/v1/activity` | Yes | Send hourly activity |
| POST | `/api/v1/pet/hatch` | Yes | Hatch a new pet |
| POST | `/api/v1/dev/pet` | Yes | Set the pet's state (development only) |

Routes that need a token return 401 `Invalid or missing device token.` without a valid one. So do unknown paths.

### PetView

The pet object returned by most routes:

```json
{
  "petId": "8f14e45f-ceea-467f-9d1c-2b7f3f0a6c11",
  "name": "Lumi",
  "health": 78.25,
  "mood": "happy",
  "bornAt": "2026-12-16T09:30:00.000Z",
  "diedAt": null,
  "aliveSeconds": 93600
}
```

- `health` is 0 to 100, with up to 2 decimals.
- `mood` is `happy`, `content`, `sad`, `mad` or `dead`. See the [mood rules](UML.md#9-pet-mood-states).
- `aliveSeconds` stops counting when the pet dies.

### POST /api/v1/devices/pair

The user gets a 6-character code from the website's Devices page. It works once and expires after 10 minutes.

```bash
curl -X POST "$BASE/api/v1/devices/pair" \
  -H 'Content-Type: application/json' \
  -d '{"code": "K7M2QX", "deviceName": "My MacBook"}'
```

| Field | Rules |
|---|---|
| `code` | 6 characters. Case does not matter. Codes never contain `O`, `0`, `I` or `1` |
| `deviceName` | 1 to 60 characters |

```json
{"success": true, "data": {"deviceToken": "<43 characters>", "deviceId": "<uuid>"}}
```

Store `deviceToken` securely, because it cannot be shown again. It stays valid until the user removes the device or resets their password.

Errors: 400 for a bad field or an invalid or expired code, 429 for too many attempts.

### GET /api/v1/distractions

Returns the contents of `shared/distractions.json` directly, without the `success`/`data` wrapper.

| Key | Contents |
|---|---|
| `version` | List version |
| `categories` | Category id to `{label, kind}` |
| `domains` | Domain to category id. Subdomains match too |
| `apps` | macOS bundle id to category id |
| `browsers` | Bundle ids treated as browsers |

### GET /api/v1/pet

Returns a [PetView](#petview). A dead pet is still returned until a new one hatches.

Errors: 404 `no_pet` if the account has never hatched one.

### POST /api/v1/activity

```bash
curl -X POST "$BASE/api/v1/activity" \
  -H "Authorization: Bearer $DEVICE_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{
    "reports": [{
      "hourStart": "2026-12-17T13:00:00Z",
      "productiveMinutes": 41,
      "distractingMinutes": 10,
      "neutralMinutes": 9,
      "distractingStreakMinutes": 0,
      "topDistractions": [{"domain": "youtube.com", "minutes": 7}]
    }]
  }'
```

| Field | Rules |
|---|---|
| `reports` | Up to 48 reports, each with a different `hourStart` |
| `hourStart` | ISO date exactly on a UTC hour, not in the future, at most 7 days old |
| `productiveMinutes`, `distractingMinutes`, `neutralMinutes` | Whole numbers from 0 to 60, totalling at most 60 |
| `distractingStreakMinutes` | Whole number from 0 to 10080 |
| `topDistractions` | Optional, up to 5 `{domain, minutes}`. `domain` is a host name, not a URL. `minutes` is 0 to 60 |

Unknown fields are rejected, and one invalid report rejects the whole request.

Returns the updated [PetView](#petview). Send the full total for an hour each time, not just the new minutes: a report replaces
the earlier one for that device and hour, and only the difference changes the pet's health. This makes retries safe.

Errors: 400 for invalid reports. 404 `no_pet` if there is no pet, although **the reports are still saved**.

### POST /api/v1/pet/hatch

Body: `{"name": "Lumi"}`, 1 to 30 characters with no control characters. Returns the new [PetView](#petview), with health 80.

Errors: 400 for an invalid name, 409 `You already have a living pet.`

### POST /api/v1/dev/pet

Only works with `LUMUS_DEV_TOOLS=1` and when `NODE_ENV` is not `production`. Otherwise it returns 404.

Body: `{"health": 50, "mad": false}`. Both fields are required. `health` is 0 to 100: 0 kills the pet, and anything higher revives it.
`mad: true` sets a 15-minute distracting streak. Returns the updated [PetView](#petview).

Errors: 400 for invalid fields, 404 `no_pet`.

---

## WebSockets

Both sockets share the HTTP port. The server pings every 30 seconds and drops a client that has not answered by the next ping.
Messages can be up to 256 KB.

A refused handshake gets a plain HTTP status: 401 (not signed in or bad token), 403 (`/live` from another site), 404 or 500.

| Close code | Meaning | What to do |
|---|---|---|
| 4001 | Signed out, or device removed | Sign in or pair again. Do not reconnect |
| 1008 | Too many messages | Slow down, then reconnect |
| 1013 | Account already has 20 open sockets | Try again later |

### /api/v1/live (Mac app)

The server sends the current pet on connect, then again each time it changes. `pet` is null if there is none.

```json
{"type": "pet", "pet": {"petId": "...", "name": "Lumi", "health": 78.25, "mood": "happy"}}
```

(Shortened here: `pet` is a full [PetView](#petview).)

To send activity, use the same `reports` as [POST /api/v1/activity](#post-apiv1activity). `id` is any string of up to 64 characters:

```json
{"type": "activity", "id": "sync-42", "reports": []}
```

The server replies with the same `id`:

```json
{"type": "ack", "id": "sync-42", "ok": true, "pet": {}}
```

```json
{"type": "ack", "id": "sync-42", "ok": false, "status": 404, "error": "no_pet"}
```

`status` is 400 for invalid reports or 404 for no pet. Messages the server cannot read, and server errors, get `{"type": "error", "error": "..."}` with no `id`.

### /live (dashboard)

Server to browser only. Each time the pet changes, the server sends new HTML for the two dashboard cards. Nothing is sent on connect.

```json
{"type": "cards", "petCard": "<section>...</section>", "todayCard": "<section>...</section>"}
```

---

## Auth API: `/auth`

For trusted server-side clients. The website does not use these JSON routes; it runs the same logic directly.

These routes check credentials but **do not create a session** or return a token.

| Method | Path | Body | Success |
|---|---|---|---|
| GET | `/auth/ping` | | `pong from auth` (text) |
| POST | `/auth/emailSignUp` | `email`, `password` | `{"success": true, "data": User}` |
| POST | `/auth/emailLogin` | `email`, `password` | `{"success": true, "data": User}` |
| POST | `/auth/sendEmailVerificationToken` | `email` | `{"success": true, "message": "..."}` |
| POST | `/auth/verifyEmail` | `email`, `token` | `{"success": true}` |
| POST | `/auth/sendResetPasswordToken` | `email` | `{"success": true, "message": "..."}` |
| POST | `/auth/verifyResetPasswordToken` | `email`, `token` | `{"success": true}`. Does not use up the code |
| POST | `/auth/resetPassword` | `email`, `token`, `password` | `{"success": true}` |

```bash
curl -X POST "$BASE/auth/emailLogin" \
  -H "API-Key: $API_KEY" \
  -H 'Content-Type: application/json' \
  -d '{"email": "me@example.com", "password": "correct horse"}'
```

`User` has `_id`, `accountId`, `email`, `username`, `authProvider`, `emailVerified` and `createdAt`, plus `displayName` and `avatarKey` if set.
It never includes the password.

- **Passwords:** at least 8 characters and at most 72 bytes.
- **Codes:** 6 characters, valid for 15 minutes and 5 wrong tries. A new code replaces the old one.
- **Sign-up** does not email a code. Call `sendEmailVerificationToken` next.
- **Login** returns 401 with `"error": "NotVerified"` if the password is right but the email is not verified.
- **The two `send...` routes** always report success for a valid email address, so they do not reveal who has an account.
- **Resetting a password** signs the user out everywhere and unpairs all their Macs.

### Google and GitHub

Open these in a browser. They need no API key.

| Method | Path | Result |
|---|---|---|
| GET | `/auth/google`, `/auth/github` | Redirects to the provider |
| GET | `/auth/google/callback`, `/auth/github/callback` | Sets `lumus_session` and redirects to `/home` |

Failures redirect to `/get-started?error=<code>`: `google_failed`, `github_failed`, `state_mismatch`, `no_email`, `sign_in_failed` or `server_error`.
An email address can only use the sign-in method it was registered with.

---

## Public API: `/api`

Open to any website (`Access-Control-Allow-Origin: *`).

| Method | Path | Response |
|---|---|---|
| GET | `/api/getName` | `{"name": "Lumus"}` |
| GET | `/api/getImage` | JPEG image, cached for 1 hour |

---

## Website routes

These return HTML or redirects and are meant for browsers. Every POST needs a `_csrf` field matching the `lumus_csrf` cookie, or it returns 403.

| Method | Path | Signed in | Purpose |
|---|---|---|---|
| GET | `/` | No | Landing page |
| GET | `/download` | No | Mac app download page |
| GET | `/download/mac` | No | Downloads `Lumus.dmg`, or redirects to `/download` if unavailable |
| GET, POST | `/get-started` | No | Sign in or sign up (`mode`, `email`, `password`) |
| GET, POST | `/verify-email` | No | Enter or resend the email code |
| GET, POST | `/forgot-password` | No | Reset a password (`intent`: `send`, `resend`, `verify`, `reset`) |
| GET | `/home` | Yes | Dashboard |
| POST | `/pet/hatch` | Yes | Hatch a pet (`name`) |
| GET, POST | `/profile` | Yes | View or change the profile (`displayName`, 1 to 50 characters) |
| POST | `/profile/avatar` | Yes | Upload `avatar` (multipart; PNG, JPEG or WebP, up to 2 MB) |
| GET | `/devices` | Yes | List paired Macs |
| POST | `/devices/pair` | Yes | Show a new pairing code |
| POST | `/devices/:deviceId/revoke` | Yes | Remove a Mac and close its live socket |
| POST | `/logout` | Yes | Sign out |

Signed-out visitors are redirected to `/get-started`. Sessions last 14 days unless `SESSION_TTL_DAYS` is set.

---

## Admin routes: `/admin`

Signing in takes a password and then an emailed code. Sessions last 48 hours and end at once if the admin is deactivated.

| Method | Path | Signed in | Purpose |
|---|---|---|---|
| GET | `/admin/login` | No | Login page |
| POST | `/admin/adminlogin` | No | Check `username` and `password`, then email a code |
| GET | `/admin/verify` | No | Code page |
| POST | `/admin/verify` | No | Check the code (`token`) and start the session |
| POST | `/admin/logout` | No | End the session. Returns `{"success": true}` |
| GET | `/admin/` | Yes | Redirects to the admin's own dashboard |
| GET | `/admin/:adminname/:adminstatus` | Yes | Dashboard |
| GET | `/admin/serverStats` | Yes | Downloads `serverStats.json` (title, date, time, timestamp) |
| GET | `/admin/adminLists` | Yes | Lists admins as JSON, without password hashes |

A failed login returns the login page with a message and status 200, not 401.
