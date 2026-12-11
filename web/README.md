# Web client (Next.js + LiveKit)

This Next.js App Router client connects to the LiveKit room created by the Python agent worker. Staff create a meeting at `/` (staff passcode + **language pair**: `bn-en`, `bn-ja` or `en-ja`) and share its signed link; a participant opening the link at `/m/<room>` picks the language they speak, requests a token from `/api/token` with that language and pair in the token attributes, joins the room, and subscribes only to the translated tracks for their language.

Two independent client-side mechanisms shape what the participant hears and sees:

- **Audio** — the raw microphones of the other participants are unsubscribed, so only the agent's `translated-*` tracks reach the speakers.
- **Video** — camera tracks are collected into the stage grid; the microphone and camera are published from the control dock.

## Setup

1. Install dependencies
```bash
cd web
npm install
```

2. Configure environment
```bash
cp .env.example .env.local
```
Set:
- `NEXT_PUBLIC_LIVEKIT_URL` (e.g. `wss://your-project.livekit.cloud`)
- `LIVEKIT_API_KEY` and `LIVEKIT_API_SECRET` (server-side for token generation)

Required for meeting links:
- `STAFF_PASSCODE` - shared staff passcode for creating meetings, at least 16 characters
- `MEETING_LINK_SECRET` - key that signs meeting links, at least 32 characters; rotating it invalidates every outstanding link

Optional:
- `AGENT_NAME` - worker to dispatch, default `meeting-interpreter` (must match the Python agent)
- `TOKEN_TTL_SECONDS` - token lifetime, default `3600`
- `MEETING_LINK_TTL_DAYS` - how long a meeting link stays joinable, default `7`
- `TRUST_PROXY` - set to `true` only behind exactly one trusted reverse proxy; enables a per-IP lockout after 10 wrong passcodes in 15 minutes

The credentials must belong to the same LiveKit project the Python agent worker runs against.

3. Run dev server
```bash
npm run dev
```

Check the client compiles and type-checks with:
```bash
npm run build
```

## The meeting layout

The room page (`app/page.tsx`) is a three-part console, all of it styled in `app/globals.css`:

| Part | Class | Contents |
|---|---|---|
| Top bar | `.topbar` | Brand mark, active language pair, room name, connection state pill |
| Stage | `.stage` | The camera grid (`.stage-grid`), or a `.stage-empty` placeholder while nobody has a camera on. The control dock sits below it. |
| Roster rail | `.roster` | Participant rows, and at the bottom the interpreter's guarantees and the signed-in identity |

The grid is `minmax(0, 1fr) 340px`; below 1080 px the rail stacks under the stage.

### Control dock

The microphone and camera are published from a single dock (`.dock`) under the stage — two pill buttons (`.dock-btn`) with a circular icon badge and a label:

| Button | Labels | Call |
|---|---|---|
| Microphone | `Unmute` / `Mute` | `LocalParticipant.setMicrophoneEnabled(!micOn)` |
| Camera | `Start video` / `Stop video` | `LocalParticipant.setCameraEnabled(!cameraOn)` |

The active button gets `.dock-btn--live` (green icon and border). A hint line under the pair states the microphone state. Both buttons are disabled while the room is not connected, show `Please wait…` while the call is in flight, and surface a `NotAllowedError` as a permission message next to the dock.

### Video

- Camera tracks come from `useTracks([Track.Source.Camera], { onlySubscribed: true })`, filtered through `useCameraTracks` so the interpreter agent can never appear in the grid.
- The local camera preview is included, because `getTrackReferences` puts `room.localParticipant` first.
- Each tile (`VideoTile`) renders the stock `VideoTrack` component with the app's `video-tile-media` class, plus a footer with the display name, a `You` chip for the local participant, and a microphone badge.
- A tile whose participant is speaking (per the translated-track level) gets `.video-tile--speaking`.
- The camera is off by default, so an audio-only meeting shows the "No video yet" placeholder rather than an empty frame.

## How it works

- **Meeting endpoint** (`app/api/meetings/route.ts`) checks the staff passcode (constant-time) and returns a fresh random room plus a link signed with HMAC-SHA256 over `v1|room|pair|exp`, valid for `MEETING_LINK_TTL_DAYS`.
- **Token endpoint** (`app/api/token/route.ts`) first verifies the meeting link's signature and expiry (403 `This meeting link is invalid` / `This meeting link has expired`, before LiveKit is contacted), then validates the participant's display name (sent as `identity`: 1-64 characters, any script, no control characters; it becomes the token `name`, and the LiveKit identity is derived from it as an ASCII slug plus a random suffix so two people with the same name do not collide), `room` (1-64 chars of `A-Za-z0-9_-`), `language` and `pair`. It canonicalizes the pair (`"JA-BN"`, `"bn_ja"`, `"bn, ja"` all normalize to `bn-ja`), creates an AccessToken with `attributes = { language, pair }`, grants room join + subscribe/publish/data, dispatches the `AGENT_NAME` worker (unless the room already has a dispatch for it), and returns `{ token, url }`. The pair also travels to the agent through `roomConfig.metadata` and the dispatch metadata. A join that requests a pair conflicting with the room's existing one is rejected with HTTP 409. Server credentials are only read from server-side env vars and errors are returned as generic messages.
- **Status** — the page listens to `interpreter-status` data messages addressed to the local identity (topic `interpreter-status`). The agent publishes them when sessions start, the language is missing/invalid, or pipeline errors occur. The banner renders the tone, the source/target language chips, and the stage of a pipeline error.
- **Audio routing** — each agent session publishes translated audio under `translated-<target>-<source_identity>` (e.g. a Bengali speaker produces `translated-en-alice`). The SFU restricts each participant's subscriptions so they only receive tracks whose target matches their `language` attribute, and the UI does not need to filter tracks manually.
- **Only the interpretation is audible** — `useOnlyTranslatedAudio` unsubscribes the remote participants' own microphone tracks and leaves the agent's `translated-*` tracks subscribed. The agent keeps its own subscription to the source microphone; that is what the speech recognition needs.
- **Subscription retry** — `useTranslatedTrackRetry` re-requests a translated track that failed to subscribe. The LiveKit client gives up after a short burst of metadata lookups and never retries on its own, so the agent's grant can land a moment after the track appears.
- **Talking effect** — `useTranslatedSpeaking` polls the agent's audio tracks every 250 ms and computes the mean-square amplitude from the deltas of `totalAudioEnergy` and `totalSamplesDuration`. It returns the set of source identities that are currently speaking, which drives the roster row pulse and the video tile glow. The server's own active-speaker state is used as a fallback (`useIsSpeaking`).
- **The interpreter is invisible** — participants with `ParticipantKind.AGENT` are filtered out of the roster, the people counter and the camera grid. The agent cannot be hidden at the LiveKit level: a hidden participant is never announced to the others, so the client would never learn about its translated tracks and no audio would be rendered.

## File map

| File | Role |
|---|---|
| `app/page.tsx` | Staff page: passcode + language pair, creates a meeting link |
| `app/m/[room]/page.tsx` | Client join page for a meeting link: name + language |
| `app/components/meeting-room.tsx` | The room console and the three audio/video hooks |
| `app/components/language-info.ts` | Language and pair labels for the UI |
| `app/components/copy-link-button.tsx` | Copy-to-clipboard with a selectable-text fallback |
| `app/api/meetings/route.ts` | Passcode check, signed meeting link creation |
| `lib/` | Pair codes, link signing, passcode/lockout helpers, config (with Vitest tests) |
| `app/globals.css` | All styling. `var(--interp-*)` design tokens, BEM-ish `--modifier` classes |
| `app/layout.tsx` | Loads `@livekit/components-styles`, so the stock `VideoTrack` CSS is already global |
| `app/api/token/route.ts` | Token minting, pair validation, agent dispatch |
