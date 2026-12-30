# Backend

Express + socket.io on port 4000. It does four things:

1. Accepts the simulator on the `/sim` socket.io namespace (shared secret) and fans every telemetry payload out to browser subscribers on the `/` namespace, keeping the last value per topic so a new subscriber gets it immediately.
2. Exposes the control API under `/api` (sim start/stop/reset, take off, land, add/remove drones, video on/off, fault injection). Most of it proxies the simulator's internal control server on port 4100.
3. Manages one MediaMTX stream per drone through the MediaMTX API (`src/control/video.ts`).
4. Serves the control panel at `/dashboard` (`public/dashboard.html`, plain HTML + JS, no build step).

## Run

Pick one, from the repo root:

```bash
docker compose watch         # Docker mode: runs everything, backend changes restart its container
```

or

```bash
npm run dev:backend          # Node mode: backend only, on :4000, restarts on save
```

Tests:

```bash
npm run test -w backend      # vitest, tests in tests/
```

## Environment

| Var | Default | Meaning |
|---|---|---|
| `PORT` | `4000` | HTTP + socket.io port |
| `SIM_URL` | `http://localhost:4100` | simulator control server |
| `SIM_SHARED_SECRET` | `sim-secret` | must match the simulator |
| `ORG_ID` | `flytbase` | first segment of every topic |
| `CORS_ORIGIN` | `*` | browser origins allowed |
| `VIDEO_API_URL` | `http://localhost:9997` | MediaMTX API |
| `VIDEO_WHEP_PUBLIC_URL` | `http://localhost:8889` | WHEP base URL announced to browsers |
| `VIDEO_AUTOSTART` | `true` | start a stream per drone at boot |

## Files

| File | Responsibility |
|---|---|
| `src/app.ts` | Wires everything together |
| `src/socket/server.ts` | Handshake, `Subscribe`/`Unsubscribe`, publish, kick helpers, fault hooks |
| `src/socket/retained.ts` | Last value per topic |
| `src/control/router.ts` | Every `/api/control/*` route |
| `src/control/sim-client.ts` | HTTP client for the simulator |
| `src/control/video.ts` | MediaMTX paths and stream modes |
| `src/control/faults.ts` | Fault windows (socket) and timers (video) |

## Extending

- **New route**: add it to `src/control/router.ts`. Validate the body, call the simulator or video controller, return JSON.
- **New fault**: add the kind to `FaultKind` and `FAULT_KINDS` in `protocol/src/index.ts`, handle it in `src/control/faults.ts`, add a button in `public/dashboard.html`.
- **New retained topic**: publish through `publish(topic, payload)` from `server.ts`; retention is automatic unless the topic ends in `/alerts`.

The full route table and fault table are in the root README.

## Incident storage

The backend entry point opens SQLite at `data/incidents.sqlite` relative to its working directory.
Set `INCIDENT_DB_PATH` to override it. Compose mounts the named volume `incident-data`
at `/data`. Rebuild the backend after installing this change. Removing that volume deletes the records.
Tests using `createApp` without a path get an isolated in-memory database.

`app.incidents` is an internal store. Its IDs identify records and do not authenticate callers.
Resolve the caller's identity and check incident access before exposing any operations to clients.
The owner can close the incident after leaving the room. Closing marks remaining participants
as having left and blocks subsequent writes.

Each lifecycle operation writes the current state and events in one SQLite transaction.
Use `history(id, lastSequence)` to read subsequent events in order. Sequence numbers start at
one for each incident, even if multiple events share a millisecond timestamp. Activity
recording requires an explicit `append` call after associating the source with an incident.
The global simulator feed is not automatically copied into incidents.

## Incident REST API

Send a fresh 32-byte random secret encoded as 64 lowercase hexadecimal characters
in the Authorization Bearer header for each new membership. Reuse the same secret
on retry and for subsequent requests. The server stores a hash and derives the
invitation separately from the owner secret. The UI sends the invitation in a URL
fragment and then in the join body. Do not log either credential.

| Method | Path | Body or result |
|---|---|---|
| POST | /api/incidents | Send name and ownerName to receive id |
| POST | /api/incidents/:id/join | Send name and invitation to receive id |
| GET | /api/incidents/:id | Incident, participants, selfId and owner-only invitation |
| POST | /api/incidents/:id/leave | Revoke live membership |
| POST | /api/incidents/:id/end | Owner only. Close and revoke all live access |

The router resolves the actor from the session. Unknown credentials return 403.
Closed incidents return 410 to recognized sessions and valid invitation holders.

## Live incident rooms

Connect to the Socket.IO namespace `/incidents` with `auth: {id, token}` using
the incident ID and the raw session secret. The server binds the actor and room.
It counts multiple sockets for one member as one presence. The first connection
and last disconnection are recorded in SQLite. Explicit departure and closure
have their own lifecycle events.

| Event | Direction | Payload |
|---|---|---|
| roster | Server to room | Full membership snapshot including online status and last simulated position |
| move | Client to server | Latitude and longitude in degrees, acknowledged after persistence |
| fleet | Server to room | Assigned simulator drones with position, per-topic samples, connectivity and camera URLs |
| catalog | Server to owners | Available simulator drone IDs and names |
| assign | Owner to server | Nonempty array of drone IDs, acknowledged after recording |
| presence | Client to server to room | One-second confirmation of the simulated participant position source |
| revoked | Server to affected sockets | left or ended |

New incident start events include initial drone IDs. Later fleet assignments are
recorded as ordered events. A reconnect receives the current assignment,
telemetry snapshot and roster. Each sample uses its source timestamp when
available, otherwise its backend receipt time before fault injection. Deliveries
are batched for 60 ms. The current telemetry cache is in memory.
 Delayed drone samples older than the most
recent delivery are ignored. Positions and lifecycle events survive restarts.
Presence is tracked by the in-process Socket.IO adapter for a single backend.

### Shared annotations

The server sends an `annotations` snapshot when a member connects and broadcasts
a new snapshot only to that incident after a successful write. Clients send
`annotate` with an acknowledgement callback and an `AnnotationChange` as defined
in the protocol package. Each creation uses a fresh random ID and version zero.
Updates and removals require the current revision and creator or owner access.

SQLite records each revision and actor in the immutable incident log. The latest
revision per ID determines the current map. A deletion stays in history and
prevents an old command from recreating that mark. Boundaries are checked in
local longitude and latitude coordinates, appropriate for the simulated site.

## Incident chat

All chat routes require active membership. Paths below are relative to
`/api/incidents/:id`.

| Method | Path | Purpose |
|---|---|---|
| POST | `/messages` | Submit a ChatDraft with a fresh request ID and optional base64 file |
| POST | `/messages/:sequence/ack` | Explicit acknowledgement by an original recipient |
| GET | `/messages/:sequence/file` | Retrieve attachment bytes after checking message visibility |

The server emits a filtered `chat:history` snapshot on socket connection.
A `chat:message` event carries one message with current acknowledgements.
Private messages use the sender and recipients' member rooms. The owner has
no implicit access to other people's private messages. Public messages are
visible to later participants, while the receipt list is fixed at send time.

Schema version 3 stores attachment bytes and retry keys in SQLite alongside
the ordered event log. The transaction commits before delivery. The client
merges HTTP and socket responses by event sequence. Reconnects replay all
visible metadata, so very long incidents may eventually need pagination.
Attachments are fetched on demand. File checks cover size, extension and
basic format signatures. They do not scan files for malware.
