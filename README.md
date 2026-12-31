# FlytBase Live Incident Response

Create a shared incident room, invite responders, watch assigned drones and
review what happened. The starter cockpit remains available at `/cockpit`.

**Start locally** from this checkout with `docker compose up --build -d`,
then open [Incident Response](http://localhost:4010). Use a private window
for the second participant. Keep the stack on a trusted machine.

- [Two-page design document](docs/design.pdf)
- [Requirement checks and limitations](docs/coverage.md)
- [Bug demonstration and recording guide](docs/demo.md)

Local pages

| URL | Page | Use it for |
|---|---|---|
| http://localhost:4010 | **Incident Response** | Create a room and copy its invitation link. |
| http://localhost:4010/cockpit | **Cockpit** | The app you extend. Map, telemetry, video. |
| http://localhost:4000/dashboard | **Control panel** | Add drones, take off, land, video on/off. Faults are tucked away at the bottom. |

To try a second participant, paste the invitation into a private browser window on
the same machine. Keep the owner tab open until you end the incident. Refreshing
preserves access within a tab. Closing the tab can lose owner access.

The incident room uses Socket.IO for presence and position updates. Choose
**Move my pin**, then select a point on the map. Check the second window for
the new coordinates and click them to center the map. All participant locations
are simulated near the default site. No device GPS is requested.

Disconnect one window to see its last known location in the other. Reconnect
to restore the roster and pins. Choosing **Leave room** removes the pin and
marks the member as having left. Closing the incident revokes all live sessions.

To share a mark, choose **Pin**, **Line**, **Area**, or **Restricted zone** and
select points on the map. Give the mark a label and choose **Share on map**.
Lines need two or more points. Areas and restricted zones need at least three
corners and close automatically. White draft outlines are private. Red zones
indicate no entry and do not control drone flight.

Select a label under **Shared map** to center the view. The creator and incident
owner can edit or remove a mark. Use **Undo** to remove the last point or
**Redraw** to replace the boundary. If someone else saves a newer revision,
cancel your draft and edit the latest version.

### Phones and unstable connections

On screens up to 1120 px wide, use the bottom shortcuts to jump between the
map, drones, team, chat and history. Switching sections preserves the draft.
The default Docker URLs use localhost. For testing the layout on one machine,
use the browser’s responsive mode. A separate device needs reachable API,
video and WebRTC addresses on a trusted network.

Under **Drones → Camera**, Auto pauses video when the browser reports data
saving, a 3G or slower connection, or less than 1.5 Mbps downstream. Select
**Pause video** manually if the browser has no network information. **Play
video** overrides the automatic pause. The choice lasts for the tab.

If the incident socket drops, the map shows last known data and editing stops.
After two seconds, the app checks for messages and receipts over HTTP. It
checks again three seconds after each response until the live room recovers.
A complete outage keeps unsent drafts in the open tab. Send them once access
returns. There is no automatic send queue.

Run `npm run test -w frontend -- tests/recovery.test.tsx` from the repository
root with all workspaces installed. This runs the React room in jsdom against
an isolated backend with SQLite and real sockets. It exercises a temporary
socket refusal, an emergency and receipt over HTTP, recovery and closure.
The map is mocked. For a visual check, try a 360 px viewport, rotate to
landscape, open chat with the keyboard visible, and verify the map and
acknowledgement controls remain reachable.

### Timeline and closed review

Open **Timeline** in a live room for highlights. Choose **All events** for
routine movements and battery updates. Search by name, text or event number.
Select a row or drag the slider to reconstruct positions and map revisions.
Attendance shows join and departure times. Times use the viewer’s local clock.
Sequence numbers give the server order, even when timestamps match. An
acknowledgement records an explicit response, not automatic proof of reading.

After **End for everyone**, the owner can open **Open read-only review**.
Bookmark that page before closing the tab. Its private link grants anyone who
has it read access to the owner's history, including files. Protect it like a
password. Guest invitations and live credentials cannot open the review.
Messages between other participants, their attachments and acknowledgements
remain private. Hidden events can leave gaps in sequence numbers.

SQLite stores events while the backend is running, including when the room
has no viewers. Drone changes include flight state, rounded battery, connection,
video availability and movement sampled about every two seconds. Dashboard
actions, simulator connections and delivered alerts are logged for affected
rooms. The record excludes video footage, stream URLs and raw telemetry
packets. Older incidents cannot recover events that were never recorded.
Review keys are issued to owners who load the updated room before closure.

### Incident drones and freshness

New incidents start with the four starter drones. Existing incidents without a
recorded selection keep Drone 1. The owner can use **Manage** in the drone panel
to choose which simulator drones belong to the incident. Start video for a
newly added drone from the control panel if needed. Simulator controls and
MediaMTX playback URLs are local development resources without access checks.
Only use the starter stack on a trusted local machine.

Select a drone to center the map and open that camera. Only one WebRTC feed
plays per incident tab. Expand telemetry topics for all reported fields,
including new and nested values. Battery warnings start at 20%, with a critical
warning at 5%. A warning based on an old sample includes that sample's status.

| State | Meaning in the incident room |
|---|---|
| Live | Updated within two seconds |
| Delayed | More than two and at most five seconds old, or video below five frames per second |
| Stale | More than five seconds old, retaining the last reading |
| Disconnected | The viewer or the relevant source lost its connection |
| Unavailable | No reading yet, device removed, field missing or camera disabled |

The simulator and browser use the local machine's clock. Known disconnections
override age for existing readings. Simulated pins stay at the selected point
and use a one-second client presence signal to confirm their reporting source.
Video status uses browser frame presentation callbacks or frame count progress.
A static scene with newly delivered frames can still be live. Disconnecting
telemetry does not imply that the independent camera stream has stopped.

For a manual check, use the dashboard to drop 100% of telemetry for eight
seconds. Readings should turn delayed, then stale, and recover with new data.
Freeze a camera separately to test the video indicator.

### Chat and acknowledgement

Open **Chat** in an incident. The default audience is everyone. Choose
**Selected people** and check one or more names for a private conversation.
Only the sender and selected participants receive that message and its files.
People who join later can read the public conversation.

Use **Photo** for camera capture on supported devices or **File** for a JPEG,
PNG, WebP, PDF or plain text file up to 5 MiB. Link your simulated position,
an assigned drone or a shared map mark to save its position with the message. Select the
location in chat to display that snapshot in pink. Clear it to return to the
current view.

Choose **Emergency** to broadcast a written instruction. It stays visible for
each original recipient until they acknowledge it. Expand the count beneath a
sent message to see who has confirmed. A missing acknowledgement means the
person has not confirmed receipt. It does not establish whether they saw it.
If sending times out, retry the unchanged draft to reuse its request ID.

The original simulator,
control API and cockpit are local development tools with unrestricted access.
Keep this stack local.

This page gets you running and through your first change. The control API,
fault injection and socket protocol are in [docs/reference.md](docs/reference.md).
If you are an AI coding agent, also read [AGENTS.md](AGENTS.md).

---

## 1. Prerequisites

You need four things on the machine. Nothing else.

| Need | Details |
|---|---|
| **Docker** | macOS: Docker Desktop. Windows: Docker Desktop with the WSL2 backend enabled. Linux: Docker Engine plus the `docker compose` plugin, and your user in the `docker` group (or prefix commands with `sudo`). Start Docker before the next step. |
| **Git** | To clone the repo. |
| **Internet** | For the first image build and for map tiles. Everything else runs locally. |
| **Free ports** | 4000, 4010, 8554, 8889 and 8189 (udp and tcp). |

Not needed: Node, npm, accounts, API keys.

Check Docker is ready:

```bash
docker compose version
```

## 2. Run it

```bash
git clone https://github.com/yogeshpriyadarshi/flytbase.git
cd flytbase
docker compose watch
```

The first run builds the images and takes a few minutes. When the log says
`Watch enabled`, open http://localhost:4010. Leave that terminal running: it
also syncs your code edits into the containers (section 5). Stop with `Ctrl+C`.

Have Node 20 and prefer running without Docker? See [Running without Docker](#running-without-docker).

## 3. Check it works

Open http://localhost:4010 and create an incident. Check the participant list,
invite a guest and use **Move my pin**. Both windows should show the change.

For the original starter checks, open http://localhost:4010/cockpit.
Within about 30 seconds check the following items.

1. The badge in the top bar says **socket connected**.
2. Four drones (**Drone 1** to **Drone 4**), each with its dock, are in the device list and on the map. Select one; battery,
   altitude and speed in the telemetry panel have numbers, not dashes.
3. The video tile plays a looping aerial clip and its label says **live**. Each
   drone plays a different clip, so switching drones changes the footage.

Now open the control panel at http://localhost:4000/dashboard in a second tab and press
**Take off** on Drone 1. In the cockpit the status pill goes
`taking_off` → `in_flight`, the drone climbs to 30 m and flies at 10 m/s in a
straight line, drawing a track on the map. Press **Land** to bring it down
where it is.

If any step fails, see [Troubleshooting](#7-troubleshooting).

## 4. Your first change

Keep `docker compose watch` running and the cockpit open. Three steps, each
smaller than the last one looks.

**Step 1: change a label (30 seconds).** Open
`frontend/src/pages/CockpitPage.tsx` and change the text `FlytBase Cockpit` in
the header to anything. Save. The browser tab updates without a reload.

**Step 2: show a value that already arrives (2 minutes).** The battery payload
carries a `temperature` that the panel does not show. Open
`frontend/src/components/TelemetryPanel.tsx`, find the `rows` array and add:

```ts
{ label: 'Battery temp', value: fmt(drone?.battery?.temperature, '°C', 0), testid: 'telemetry-battery-temp' },
```

Save. A new row shows `30 °C`. Everything the simulator sends is already in
the store as `data[deviceId][attribute]`; a panel just reads it.

**Step 3: add a value end to end (5 minutes).** Add a link-quality percentage
to the heartbeat. Three files, one line each:

1. `protocol/src/index.ts`, in `HeartbeatPayload` (optional, because docks send heartbeats too):
   ```ts
   link_quality?: number;
   ```
2. `simulator/src/drone.ts`, replace the `return` line inside `heartbeat()`:
   ```ts
   const away = distanceM(this.home, { latitude: this.latitude, longitude: this.longitude });
   return { connected: true, system_time: now, device_heartbeat_timestamp: now, link_quality: Math.max(0, Math.round(100 - away / 50)) };
   ```
3. `frontend/src/components/TelemetryPanel.tsx`, in `rows`:
   ```ts
   { label: 'Link', value: fmt(drone?.heartbeat?.link_quality, '%', 0), testid: 'telemetry-link' },
   ```

Save all three. The simulator and backend containers restart (a second or
two), the panel shows `Link 100 %`, and it drops as the drone flies away from
its dock. That is the whole pattern: type it in `protocol`, produce it in
`simulator`, read it in `frontend`. Commands, faults and new panels follow the
same three-file shape; see [Where to add things](docs/reference.md#where-to-add-things).

## 5. Editing code

Save the file. That is all.

| You change | What happens |
|---|---|
| `frontend/src/**` | Browser updates in place, no reload |
| `backend/src/**` | Backend container restarts, 1 to 2 s |
| `simulator/src/**` | Simulator container restarts, 1 to 2 s |
| `protocol/src/**` | All three above |
| a `package.json` | That image is rebuilt, about a minute |

Useful commands:

```bash
docker compose logs -f backend               # logs of one service
docker compose up --build                    # run without file syncing
docker compose -f docker-compose.yml up --build   # production-style images (static frontend behind nginx)
docker compose down                          # stop everything
```

## 6. What is in the repo

```
flytbase-ahc-swe-qa-hackathon/
├── frontend/       Cockpit UI. React 18 + Vite + Cesium. Served by nginx on :4010.
├── backend/        Express + socket.io on :4000. Fans telemetry out to browsers,
│                   exposes the control API, serves the control panel.
├── simulator/      Drone and dock state machines. Publishes telemetry to the backend.
├── video/          MediaMTX. Streams one of four bundled clips per drone over WebRTC (WHEP) on :8889.
├── protocol/       TypeScript types shared by all of the above: topics, payloads, commands.
├── docs/reference.md  Control API, faults, socket protocol, where to add things.
├── docker-compose.yml
└── .env.example    Every setting, with its default.
```

How data flows:

```
 Browser :4010            Backend :4000                    Simulator (internal :4100)
┌──────────────┐ socket.io ┌──────────────┐ socket.io /sim ┌──────────────────┐
│ Cockpit      │◄─────────►│ Express +    │◄──────────────│ N docks + drones │
│ React+Cesium │           │ socket.io    │  HTTP control  │ takeoff / land   │
└──────────────┘           │ + dashboard  │───────────────►│ fixed heading    │
       │ WebRTC (WHEP)     └──────┬───────┘                └──────────────────┘
       ▼                          │ MediaMTX API
┌──────────────┐                  ▼
│ Video :8889  │◄─────── one looping clip stream per drone (ffmpeg inside MediaMTX)
└──────────────┘
```

Each folder has its own README with more detail.

## 7. Troubleshooting

| Symptom | Cause and fix |
|---|---|
| Map is black or blank | Tiles need internet. Try `MAP_TILES=osm` in `.env`. |
| Video tile says `off` | `docker compose logs video backend`. Start it from the control panel. |
| Video stays black on Windows | Docker Desktop needs WSL2. Ports 8889 and 8189 (udp and tcp) must be free. |
| Windows: `frontend` restarts with `99-cockpit-config.sh: not found` | The clone has CRLF line endings. Pull the latest `main` (it ships `.gitattributes` and a Dockerfile fix) and run `docker compose build --no-cache frontend`. |
| Badge says `socket disconnected` | Backend not up yet. `curl localhost:4000/api/health`. |
| Port 4010 or 4000 already in use | Change `ports:` in `docker-compose.yml` and `API_URL` in `.env`. |
| Changes not showing up | Use `docker compose watch`, not `up`. Or rebuild that service: `docker compose up --build -d frontend`. |
| Everything is weird | `docker compose down && docker compose up --build`. Simulator state resets. Incident records persist in the incident-data volume. |

## Running without Docker

If you already have Node 20, the backend, simulator and frontend can run with
npm. Only the video server stays in Docker.

```bash
npm install
docker compose up -d video
npm run dev
```

`npm run dev` starts all three with colour-coded logs. The cockpit is then on
http://localhost:5173 and the control panel on http://localhost:4000/dashboard.
Hot reload works the same way. If the video tile says `off`, the video
container is not running.
