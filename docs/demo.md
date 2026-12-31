# Five-minute recording guide

The two deliverables are [the design PDF](design.pdf) and a video link that opens without signing in. Use your own voice. Treat the notes below as prompts. Change anything that does not match your actual process. Keep room secrets, invitation links, review links and private data out of the recording.

## Before recording

From the repository root use Node 20 with all workspaces installed. A fresh checkout needs `npm ci`. The test machine must allow loopback sockets. The drill starts an isolated test server and does not require the running Docker stack.

```sh
npm run typecheck
npm test
npm run build -w frontend
npm run drill -- all
```

The full suite has 76 tests. The drill runs the 32 frontend and cross-service tests on each copy. Look for 32 passes on clean and 31 passes plus one meaningful failure on each modified copy. The aggregate command checks for a clean pass and a failure on every modified copy. Inspect the actual failure names and messages before claiming a detection. A setup error or an unrelated timeout is not evidence of the intended defect.

| Command argument | Product change in temporary copy | Evidence to look for |
|---|---|---|
| `clean` | None | 32 checks pass |
| `banner` | Emergency visibility depends on chat being open | Missing warning on the map |
| `pin` | Round longitude before Cesium placement | 73.69000° observed for 73.69443° |
| `freeze` | Treat a playing connection as fresh frames | Live after 5.25 seconds with no frame progress |
| `receipt` | Filter by original message sequence after a later acknowledgement | Owner expects one new receipt and receives zero |
| `replay` | Replace messages on reconnect with older history | Previously dismissed emergency reappears |

## Recording plan · aim for 4 minutes 40 seconds

**0:00–1:00 · Show the evidence.** Enlarge the terminal. Run each command separately so a deliberate failure does not stop the demonstration.

```sh
npm run drill -- clean
npm run drill -- freeze
npm run drill -- receipt
```

Explain the frame count and the two time thresholds while the checks run. Point at the expected and actual state. For the receipt, explain that a new acknowledgement can refer to an older message. Each individual broken run exits with a failure code by design. The next clean run uses untouched source. JSON under `qa-results/` is overwritten per variant. The switch affects only a temporary test copy. The Docker app stays healthy.

**1:00–1:45 · Explain the product.** Show the architecture on page one. Follow one map annotation from the responder through validation, storage and socket distribution. Explain what a late joiner sees when the annotation has changed since a message was sent.

**1:45–2:25 · Explain how you directed development.** Use `git log --oneline -10` to recall the order of the phases. Describe a decision you made, what you asked the agent to implement and how you checked it. Explain why a precise map fixture matters. Avoid claiming that independent agents or a live browser were used for the drill.

**2:25–3:35 · Explain the test design.** Show page two. Describe which observations come from the rendered room, actual network calls, Cesium entity coordinates and synthetic frame counters. Explain why the same suite runs regardless of the switch. Show the assertion details for one case. Mention that the socket-refusal test checks recovery, duplicate suppression, draft retention and closure.

**3:35–4:15 · Explain limits.** Discuss server sequence versus human awareness, private review scope, simulated location and the absence of archived footage. Explain which checks still require a physical device or a real browser.

**4:15–4:40 · Close with priorities.** Pick the highest-risk gap and describe a two-week plan. Include the measurement you would use to decide whether the change helped.

## Final submission check

- [ ] Confirm the PDF name, agent/model description and decisions match your own work.
- [ ] Review the two PDF pages and the latest clean and broken run evidence.
- [ ] Record with your own narration and verify the duration is at most five minutes.
- [ ] Open the video link in a signed-out private window to verify viewing permissions.
- [ ] Submit the PDF and video link through the portal in the assignment email. Check the deadline against the receipt time in that email.
