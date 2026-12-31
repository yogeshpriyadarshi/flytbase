# Incident response verification

The IDs follow the [product requirements](https://docs.google.com/document/d/1KKI-pxt-euBlQW_EJ-kKIRyzI56fcSEyyxUYuiBrndE/edit?tab=t.6ch5ryq1bd50). Each row describes the check a reviewer can make. The evidence column identifies automated coverage or a manual check. A passing component test only covers the stated boundary.

| ID | Outcome to check | Evidence and limits |
|---|---|---|
| FR-1.1 | Create one incident with a name and owner | Entry tests and HTTP retry tests |
| FR-1.2 | Copy an invitation, then use its fragment in a private window | Entry and incident API tests. Clipboard transfer is manual |
| FR-1.3 | Guest supplies a display name only | Guest routing and join tests |
| FR-1.4 | Compare joined, connected, disconnected and left states across two windows | Real socket roster and history tests. Display names can collide |
| FR-1.5 | Owner closes the room. A guest loses socket and HTTP access | Recovery test and API tests cover revocation, including while disconnected |
| FR-1.6 | Credentials from room A fail in B | Incident API and socket tests. Starter dashboard, media endpoints and cockpit remain local, unrestricted tools |
| FR-2.1 | Check the active timer and closure notice | Closure tested. Elapsed time display needs visual inspection |
| FR-2.2 | Move a simulated pin, disconnect and reconnect | Socket and room tests check coordinates, last-known status and recovery |
| FR-2.3 | Select another drone and check its coordinates and feed | Fleet tests check stream selection. Actual video content and map alignment require a browser |
| FR-2.4 | Draw and revise the affected area | Shared versioned shapes represent the incident footprint. No dedicated incident perimeter or automated tracking |
| FR-3.1 | Assign drones and reconnect | Fleet assignment and isolation tests |
| FR-3.2 | Compare battery, position, flight and camera ages independently | Component tests for battery thresholds, frame progress, age and connection. Alerts show their timestamp |
| FR-3.3 | Expand a previously unknown nested reading | Fleet component test with a custom sensor |
| FR-4.1 | Share a field report and download its file | Chat attachment and replay tests. Phone capture needs a device |
| FR-4.2 | Send a group message, check exclusion of others and acknowledge | HTTP, socket, polling and file authorization tests |
| FR-4.3 | Create, edit and delete pins, routes and exclusion zones | Store validation, real socket updates and Cesium entity geometry |
| FR-4.4 | Open a message after the referenced mark changes | Original map revision and audience survive restart in storage tests |
| FR-5.1 | Join late and find an earlier update | Activity API and socket replay tests. Comprehension needs user research |
| FR-5.2 | Inspect attendance, changes, shared context and simulator events in sequence | Timeline tests. Review uses owner visibility. Other groups' private messages are excluded. Positions are sampled and video is not archived |
| FR-5.3 | Try a live write after closure | Server authorization, immutable event triggers and disabled review controls |

## Non-functional checks

| Section | Current check | Remaining work |
|---|---|---|
| 8.1 | Fake clock tests cover Live through 2 s, Delayed through 5 s, Stale after 5 s, Disconnected and Unavailable. Low frame rate can also yield Delayed | Check real frame decoding and cross-device clock skew |
| 8.2 | Test navigation and draft preservation in jsdom | Verify 360 px, tablet and desktop layouts with a real keyboard and touch. Inspect focus and overflow |
| 8.3 | Drop telemetry, refuse sockets, poll over HTTP, retry video and recover. Test data-saving overrides | Measure join latency and usage under constrained bandwidth |
| 8.4 | Check per-room tokens, message audience, file permissions and closure | Secure independent starter services and add review-link revocation before deployment |
| 8.5 | Check sequenced events, read-only closure and database reopen | Sequence reflects server receipt order. Test long incidents, concurrent load and backup recovery |

## Evidence boundaries

The full suite runs with `npm test`. See [the drill](demo.md) for the smaller repeated suite.
Key tests live in `backend/tests/{api,incident-api,incidents}.test.ts`,
`frontend/src/pages/Incidents.test.tsx`, `frontend/src/components/` and
`frontend/tests/recovery.test.tsx`. The last test runs a React guest against
a real backend with a second HTTP actor. It replaces the WebGL map.

No phone join-time measurements, usability study, load test, long soak,
full accessibility audit or pixel comparison are claimed. For a manual drill,
ask a late joiner to identify the latest restricted area and the last confirmed
receipt before anyone briefs them. Record elapsed time, wrong answers and any
help needed. Repeat with a short telemetry interruption.
