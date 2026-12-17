# Lumus Express: UML

Diagrams of the server as the code is today. They are written in Mermaid, so GitHub renders them on this page.
For requests, responses and limits, see [API.md](API.md).

1. [Components](#1-components)
2. [Activity pipeline classes](#2-activity-pipeline-classes-observer-pattern)
3. [Live updates and rate limiting classes](#3-live-updates-and-rate-limiting-classes)
4. [Data model](#4-data-model)
5. [Sequence: pairing a Mac](#5-sequence-pairing-a-mac)
6. [Sequence: activity sync](#6-sequence-activity-sync)
7. [Sequence: website sign-in](#7-sequence-website-sign-in)
8. [Sequence: admin sign-in](#8-sequence-admin-sign-in)
9. [Pet mood states](#9-pet-mood-states)

## 1. Components

`server.ts` mounts one router per service and attaches the WebSocket server to the same HTTP port.

```mermaid
flowchart LR
    Browser["Browser"]
    Mac["Lumus Mac app"]
    Client["API-Key client"]

    subgraph Server["Express server (server.ts)"]
        Web["WebService<br/>pages, /api/*"]
        Account["AccountPages<br/>/home /profile /devices"]
        Auth["AuthService<br/>/auth"]
        Admin["AdminService<br/>/admin"]
        Pet["PetService<br/>/api/v1"]
        Live["LiveService<br/>/live, /api/v1/live"]
        Storage["StorageService"]
        Users["userService"]
        Email["emailService"]
        Repos["dbServices<br/>repositories"]
    end

    Mongo[("MongoDB<br/>lumusExpress")]
    R2[("Cloudflare R2")]
    Gmail["Gmail"]
    OAuth["Google / GitHub OAuth"]

    Browser -->|"session cookie + CSRF"| Web
    Browser -->|"admin cookie"| Admin
    Browser <-->|"WebSocket /live"| Live
    Mac -->|"Bearer device token"| Pet
    Mac <-->|"WebSocket /api/v1/live"| Live
    Client -->|"API-Key header"| Auth

    Web --> Account
    Web --> Auth
    Web --> Storage
    Account --> Storage
    Account --> Pet
    Account --> Repos
    Admin --> Auth
    Auth --> Users
    Auth --> Email
    Auth --> OAuth
    Auth --> Repos
    Pet --> Repos
    Pet --> Live
    Live --> Repos
    Users --> Repos
    Repos --> Mongo
    Storage --> R2
    Email --> Gmail
```

## 2. Activity pipeline classes (observer pattern)

`PetService.ts` attaches the three observers in the order shown by the numbers. `Subject.notify` awaits them one by one,
so `LiveUpdateObserver` must stay last: the pet it pushes then already has its new health.
An observer that throws is logged and does not stop the others.

```mermaid
classDiagram
    class Observer~E~ {
        <<interface>>
        +update(event: E) void | Promise
    }
    class Subject~E~ {
        -observers: Observer[]
        +attach(observer) void
        +detach(observer) void
        +notify(event: E) Promise
    }
    class ActivityIngestor {
        +ingest(accountId, deviceId, reports) Promise
    }
    class PetHealthObserver {
        +update(event) Promise
    }
    class UsageLogObserver {
        +update(event) void
    }
    class LiveUpdateObserver {
        +update(event) Promise
    }
    class ActivityReceivedEvent {
        <<interface>>
        +accountId: string
        +deviceId: string
        +changes: ReportChange[]
    }
    class ReportChange {
        <<interface>>
        +report: ParsedReport
        +applied: AppliedState | null
    }
    class PetDiedEvent {
        <<interface>>
        +accountId: string
        +petId: string
        +petName: string
        +diedAt: Date
    }

    Subject <|-- ActivityIngestor : ActivityReceivedEvent
    Subject <|-- PetHealthObserver : PetDiedEvent
    Observer <|.. PetHealthObserver
    Observer <|.. UsageLogObserver
    Observer <|.. LiveUpdateObserver
    Subject o-- Observer
    ActivityIngestor --> PetHealthObserver : 1 notifies
    ActivityIngestor --> UsageLogObserver : 2 notifies
    ActivityIngestor --> LiveUpdateObserver : 3 notifies
    ActivityIngestor ..> ActivityReceivedEvent : publishes
    PetHealthObserver ..> PetDiedEvent : publishes
    ActivityReceivedEvent *-- ReportChange
```

`PetDiedEvent` is published, but nothing is attached to `PetHealthObserver` yet, so no code reacts to it.

## 3. Live updates and rate limiting classes

```mermaid
classDiagram
    class LiveHub {
        -byAccount: Map~string, Set~
        +add(client: LiveClient) boolean
        +remove(client: LiveClient) void
        +count(accountId) number
        +closeDevice(accountId, deviceId) void
        +petChanged(accountId) Promise
        +notifyPetChanged(accountId) void
    }
    class LiveClient {
        <<union>>
        +kind: web | device
        +socket: WebSocket
        +accountId: string
    }
    class WebClient {
        +sessionToken: string
        +csrfToken: string
    }
    class DeviceClient {
        +deviceId: string
        +token: string
    }
    class LiveUpdateObserver {
        +update(event) Promise
    }
    class WindowCounter {
        -count: number
        -resetAt: number
        -max: number
        -windowMs: number
        +isFull() boolean
        +record() void
    }
    class FailureCounter {
        -store: Map
        -max: number
        -windowMs: number
        +isBlocked(key) boolean
        +record(key) void
    }

    LiveHub o-- "0..20 per account" LiveClient
    LiveClient <|-- WebClient
    LiveClient <|-- DeviceClient
    LiveUpdateObserver --> LiveHub : petChanged
    DeviceClient ..> WindowCounter : 30 messages per minute
    note for FailureCounter "Used by AdminService: failed logins per user+IP, per IP, per user"
```

`LiveHub` and every rate limit live in memory. With more than one server instance, an update only reaches sockets
opened on the instance that handled it, and each instance counts its limits separately.

## 4. Data model

MongoDB database `lumusExpress`. MongoDB does not enforce these relationships; the code links documents by `accountId`,
`petId` and `deviceId`. Admins are separate from users and are linked by email and user name.

```mermaid
erDiagram
    users ||--o{ sessions : "accountId"
    users ||--o{ devices : "accountId"
    users ||--o{ pairing_codes : "accountId"
    users ||--o{ pets : "accountId"
    users ||--o{ activity_reports : "accountId"
    users ||--o{ tokens : "email"
    devices ||--o{ activity_reports : "deviceId"
    pets |o--o{ activity_reports : "applied.petId"
    AdminUsers ||--o{ admin_sessions : "adminEmail"
    AdminUsers ||--o{ admin_pending : "userName"
    AdminUsers ||--o{ tokens : "adminEmail"

    users {
        string accountId UK
        string email UK
        string username
        string password "bcrypt, email accounts only"
        string authProvider "email, google or github"
        boolean emailVerified
        string displayName "optional"
        string avatarKey "optional, R2 key"
        date createdAt
    }
    sessions {
        string tokenHash UK "SHA-256"
        string accountId FK
        date createdAt
        date expiresAt
    }
    devices {
        string deviceId
        string accountId FK
        string tokenHash UK "SHA-256"
        string name
        date createdAt
        date lastSeenAt
    }
    pairing_codes {
        string codeHash UK "SHA-256"
        string accountId FK
        date expiresAt "10 minutes"
    }
    pets {
        string petId UK
        string accountId FK
        string name
        float health "0 to 100"
        date bornAt
        date diedAt "null while alive"
        int distractingStreakMinutes
        date updatedAt
    }
    activity_reports {
        string accountId FK
        string deviceId FK
        date hourStart "UTC hour"
        int productiveMinutes
        int distractingMinutes
        int neutralMinutes
        array topDistractions "max 5"
        int distractingStreakMinutes
        object applied "petId and minutes counted, or null"
        date receivedAt
    }
    tokens {
        string tokenID
        string email
        string token "SHA-256"
        string tokenType
        date date
        date expiresAt "15 minutes"
        int attempts "max 5"
    }
    AdminUsers {
        string userName
        string adminEmail
        string adminRole
        string hashedPassword "bcrypt"
        boolean active
    }
    admin_sessions {
        string userEmail FK
        string sessionType
        string sessionHash "SHA-256"
        date ExpiryDate "48 hours"
    }
    admin_pending {
        string pendingHash "SHA-256"
        string username FK
        date expiresAt "10 minutes"
    }
```

### Indexes the code relies on

The server does **not** create indexes at startup, so a new database needs them added by hand.

| Collection | Index | Why it matters |
|---|---|---|
| `pets` | unique `accountId` where `diedAt` is null | Stops two hatches at the same moment from creating two living pets |
| `activity_reports` | unique `accountId, deviceId, hourStart` | Stops simultaneous syncs from storing the same hour twice |
| `pairing_codes` | unique `codeHash` | Detects a colliding code, so another is generated |
| `users` | unique `email`, unique `accountId` | Stops two simultaneous sign-ups from creating the same account |
| `sessions`, `devices` | unique `tokenHash` | Fast lookup on every signed-in request |
| `sessions`, `pairing_codes`, `tokens` | TTL on `expiresAt` | Removes expired rows (expiry is also checked in code) |

## 5. Sequence: pairing a Mac

```mermaid
sequenceDiagram
    actor User
    participant Web as AccountPages
    participant App as Mac app
    participant Pet as PetService
    participant DB as MongoDB

    User->>Web: POST /devices/pair (session + CSRF)
    Web->>DB: insert pairing_codes (hash, expires in 10 min)
    Web-->>User: page showing the 6-character code
    User->>App: types the code
    App->>Pet: POST /api/v1/devices/pair {code, deviceName}
    Pet->>DB: find and delete the code (single use)
    alt code is valid
        Pet->>DB: insert devices (token hash)
        Pet-->>App: 200 {deviceToken, deviceId}
        Note over App: The raw token is only sent this once
    else unknown or expired
        Pet-->>App: 400 That code is invalid or has expired.
    end
```

## 6. Sequence: activity sync

The same pipeline runs for `POST /api/v1/activity` and for an `activity` message on `/api/v1/live`.

```mermaid
sequenceDiagram
    participant App as Mac app
    participant API as PetService / LiveService
    participant Ing as ActivityIngestor
    participant Health as PetHealthObserver
    participant Log as UsageLogObserver
    participant Push as LiveUpdateObserver
    participant Hub as LiveHub
    participant DB as MongoDB
    participant Socks as Open sockets

    App->>API: reports (max 48 hours)
    API->>API: check device token, parseReports
    API->>Ing: ingest(accountId, deviceId, reports)
    loop each report
        Ing->>DB: upsert the hour, get the previous version
    end
    Ing->>Health: update(event)
    loop each hour since the pet was born, oldest first
        Health->>DB: compareAndSetApplied (claims the difference)
        Health->>DB: applyHealthDelta (atomic, clamped 0 to 100)
    end
    Ing->>Log: update(event)
    Ing->>Push: update(event)
    Push->>Hub: petChanged(accountId)
    Hub->>DB: load the current pet
    Hub-->>Socks: cards (web) or pet (device)
    API->>DB: load the current pet
    API-->>App: PetView, or 404 no_pet
```

Re-sending an hour is safe. Only the minutes not yet counted in `applied` change the pet's health.

## 7. Sequence: website sign-in

```mermaid
sequenceDiagram
    actor User
    participant Web as WebService
    participant Auth as AuthService / passport
    participant OAuth as Google / GitHub
    participant DB as MongoDB

    alt email and password
        User->>Web: POST /get-started (CSRF)
        Web->>Auth: email-login strategy
        Auth->>DB: find user, compare bcrypt hash
        alt wrong email or password
            Web-->>User: 400 page with one generic message
        else email not verified
            Web->>Auth: email a new code
            Web-->>User: 303 /verify-email
        else correct
            Web->>DB: insert sessions (token hash)
            Web-->>User: lumus_session cookie, 303 /home
        end
    else Google or GitHub
        User->>Auth: GET /auth/google or /auth/github
        Auth-->>User: state cookie, redirect to provider
        User->>OAuth: approves
        OAuth-->>User: redirect to the callback
        User->>Auth: GET callback with code and state
        Auth->>Auth: state must match the cookie
        Auth->>OAuth: exchange the code, read the verified email
        Auth->>DB: find or create the user
        alt email belongs to another sign-in method
            Auth-->>User: 303 /get-started?error=sign_in_failed
        else
            Auth->>DB: insert sessions (token hash)
            Auth-->>User: lumus_session cookie, 303 /home
        end
    end
```

## 8. Sequence: admin sign-in

```mermaid
sequenceDiagram
    actor Admin
    participant Svc as AdminService
    participant Auth as AuthService
    participant Mail as emailService
    participant DB as MongoDB

    Admin->>Svc: POST /admin/adminlogin {username, password}
    Svc->>Svc: blocked after too many failures?
    Svc->>DB: find AdminUsers, compare bcrypt hash
    Svc->>Auth: SendAuthSessionTokenAdmin
    Auth->>Mail: email a 6-character code
    Svc->>DB: insert admin_pending (10 min)
    Svc-->>Admin: admin_pending cookie, 303 /admin/verify
    Admin->>Svc: POST /admin/verify {token}
    Svc->>DB: find admin_pending from the cookie
    Svc->>Auth: validateAdminAuthSessionToken
    Auth->>DB: check and use up the code, insert admin_sessions
    Svc-->>Admin: admin_session cookie (48 h), 303 /admin/
```

## 9. Pet mood states

Mood is calculated from health and the current distracting streak each time it is read; it is not stored.
The first matching rule wins: dead, mad, sad, content, happy.

```mermaid
stateDiagram-v2
    [*] --> Happy : hatch, health 80
    Happy --> Content : health below 75
    Content --> Happy : health 75 or more
    Content --> Sad : health below 40
    Sad --> Content : health 40 or more
    Happy --> Mad : streak 15 min or more
    Content --> Mad : streak 15 min or more
    Sad --> Mad : streak 15 min or more
    Mad --> Happy : streak under 15, health 75 or more
    Mad --> Content : streak under 15, health 40 to 74
    Mad --> Sad : streak under 15, health under 40
    Sad --> Dead : health 0
    Mad --> Dead : health 0
    Dead --> [*] : a new egg is a new pet
```

| Minute type | Health change |
|---|---|
| Productive | +0.25 |
| Distracting | -1 |
| Neutral | 0 |

One sync can carry many hours, so a pet can skip states, for example from happy straight to dead.
