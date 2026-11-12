# Meeting Interpreter

A real-time bidirectional meeting interpreter built with [LiveKit Agents](https://docs.livekit.io/agents/) (Python) and a Next.js (TypeScript) web client. A room runs one **language pair** — Bengali ⇄ English (`bn-en`), Bengali ⇄ Japanese (`bn-ja`) or English ⇄ Japanese (`en-ja`). For each remote participant, the agent creates a dedicated translation session that hears their speech in their selected language and publishes translated audio into the room under `translated-<target>-<source_identity>`; SFU-level track subscription permissions ensure each participant only receives translations into their selected language.

The interpreter is **invisible in the meeting UI**: it stays a normal participant in the LiveKit room (its translated tracks have to be discoverable), but the web client filters it out of the participant list and the people counter. A participant hears **only the interpretation** — the raw voices of the other participants are unsubscribed client-side, and the talking effect on a participant's row is driven by the level of *their* translated track, so the row pulses while their interpretation plays.


## Quickstart

### 1) Agent (Python)

```bash
# Install dependencies with uv
uv sync

# Copy and configure environment
cp .env.example .env
# Set LIVEKIT_URL, LIVEKIT_API_KEY, LIVEKIT_API_SECRET
# Optionally override STT_MODEL / LLM_MODEL / TTS_MODEL, voices, AGENT_NAME

# Run tests and lint
uv run pytest -q        # 130 tests
uv run ruff check .

# Local development worker
uv run python -m agent.main dev

# Production worker (LiveKit Cloud agent deployment)
uv run python -m agent.main start
```

`agent/main.py` loads config (failing fast with variable *names* only), registers an `AgentServer` whose `agent_name` comes from `AGENT_NAME` (default `meeting-interpreter`), resolves the room's language pair from the dispatch/room metadata, and for each room creates an `InterpreterManager` that spawns one `AgentSession` per remote participant based on their `language` attribute. Sessions restart when that attribute changes and are closed on disconnect.

### 2) Web client (Next.js)

```bash
cd web
npm install
cp .env.example .env.local
# Set NEXT_PUBLIC_LIVEKIT_URL, LIVEKIT_API_KEY, LIVEKIT_API_SECRET
# (same LiveKit project as the agent) and optionally LIVEKIT_ROOM_NAME / AGENT_NAME

npm run dev
# Open http://localhost:3000
```

Join with an identity, choose a language pair and your language, then press **Start speaking (unmute)** to publish your microphone - the agent can only translate audio from participants who are unmuted. For the chosen pair, a participant receives translations into the partner language (`translated-<target>` tracks):

- **Bengali ⇄ English** (`bn-en`): English speakers receive `translated-bn`, Bengali speakers receive `translated-en`
- **Bengali ⇄ Japanese** (`bn-ja`): Bengali speakers receive `translated-ja`, Japanese speakers receive `translated-bn`
- **English ⇄ Japanese** (`en-ja`): English speakers receive `translated-ja`, Japanese speakers receive `translated-en`

Each translated track additionally carries the identity of the participant it was translated from (`translated-en-alice`), so the receiver knows whose interpretation is playing.


## Configuration

Agent variables (`.env.example`, parsed by `agent/config.py`):

| Variable | Default | Notes |
|---|---|---|
| `LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET` | — | required; missing names are reported, values never are |
| `STT_MODEL` | `deepgram/nova-3` | LiveKit Inference model ID |
| `LLM_MODEL` | `openai/gpt-4o-mini` | LiveKit Inference model ID |
| `TTS_MODEL` | `cartesia/sonic-3` | LiveKit Inference model ID |
| `TTS_VOICE_BN` | `314be1d2-3d14-468d-be40-08a1af7df49d` | Cartesia voice for Bengali output |
| `TTS_VOICE_EN` | `47c38ca4-5f35-497b-b1a3-415245fb35e1` | Cartesia voice for English output |
| `TTS_VOICE_JA` | `aa3ccc4a-cfd8-405c-acf5-1873a527b006` | Cartesia voice for Japanese output ("Yuzuki") |
| `LANGUAGE_PAIR` | `bn-en` | default room pair (`bn-en`, `bn-ja` or `en-ja`); a join request can override it |
| `AGENT_NAME` | `meeting-interpreter` | worker registration / dispatch name |
| `TOKEN_TTL_SECONDS` | `3600` | must be a positive integer |

Web variables (`web/.env.example`):

- `NEXT_PUBLIC_LIVEKIT_URL` (client-visible room URL; also used by the token route when `LIVEKIT_URL` is unset)
- `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET` (server-side token generation only)
- `LIVEKIT_ROOM_NAME` (optional, default `interpreter-room`) - the shared meeting room
- `AGENT_NAME` (optional, default `meeting-interpreter`) - must match the agent's `AGENT_NAME`
- `LANGUAGE_PAIR` (optional, default `bn-en`) - default pair when a join request omits one
- `TOKEN_TTL_SECONDS` (optional, default `3600`)

The join request sends the selected pair; the token endpoint stamps it into the token attributes, the dispatch metadata and `roomConfig.metadata`, and the agent reads it to run one pair per room. Joining an existing room with a conflicting pair is rejected.

The web client must point at the **same LiveKit project** as the agent, otherwise the dispatch lands in a project with no registered worker and no translation session starts.

## How the audio path works

Four LiveKit behaviours decide whether a participant hears the interpretation. They are easy to get wrong, so they are pinned down here.

**1. The agent's translated tracks are restricted with SFU permissions.**
`InterpreterManager._recompute_permissions()` calls `set_track_subscription_permissions(allow_all_participants=False, ...)`. That list has **allow-list semantics**: a participant that is *absent* from the list is denied every track the agent publishes, and a participant that is present but whose list is *empty* is denied all of them too. A participant with a missing or invalid `language` attribute is therefore denied every translation until the attribute becomes readable — `on_attributes_changed` re-applies the grant as soon as it does.

**2. A denied subscription is never retried by the SDK.**
The LiveKit web client gives up after a short burst of metadata lookups and fires `TrackSubscriptionFailed`, leaving the participant silent even though the translation was produced. The agent's grant can land a moment after the track appears, so the web client re-requests the subscription itself (`useTranslatedTrackRetry` in `web/app/page.tsx`).

**3. Raw voices are muted client-side, the translated track is not.**
LiveKit plays every subscribed remote audio track, so the receiver would otherwise hear the other participant's untranslated speech on top of the interpretation. `useOnlyTranslatedAudio` unsubscribes the remote participants' microphone tracks and leaves the agent's `translated-*` tracks subscribed. The agent keeps its own subscription to the source microphone — that is what the speech recognition needs.

**4. The agent must not be hidden at the LiveKit level.**
`ParticipantPermission.hidden` is exposed by livekit-agents as `WorkerPermissions(hidden=True)`, but it cannot be used here: the LiveKit server never broadcasts a hidden participant's `ParticipantInfo` to the other participants, and the web client discovers remote tracks *only* through `ParticipantInfo`. A hidden agent would therefore publish tracks that the client never learns about, and `RoomAudioRenderer` would render nothing — a total audio outage. The interpreter is hidden **client-side** instead: `web/app/page.tsx` filters participants with `ParticipantKind.AGENT` out of the list and the people counter, while the status banner keeps reporting translation health.

## The talking effect

The receiver unsubscribes from the source participant's raw microphone, and LiveKit reacts to that: when a participant unsubscribes from a publisher, the server sends a speaker update that clears that publisher's speaking state for this subscriber (`livekit-server`, `pkg/rtc/room.go`, `onSubscribeStatusChanged`). The source participant would therefore stop showing a talking effect even while their interpretation is playing.

The talking effect is consequently driven by the **translated track's own audio level**, not by the server's active-speaker state:

- the agent names each translated track `translated-<target>-<source_identity>`, so the receiver knows whose interpretation is playing (`agent/routing.py`, `track_name_for_source`);
- the web client polls the agent's audio tracks every 250 ms and computes the mean-square amplitude from the deltas of `totalAudioEnergy` and `totalSamplesDuration` (`useTranslatedSpeaking` in `web/app/page.tsx`);
- a participant's row pulses while that value is above `SPEAKING_LEVEL_THRESHOLD`.

The server's own speaking state is still used as a fallback (`useIsSpeaking`), so a participant whose own microphone is audible somewhere else in the room still pulses.

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| The agent logs "translated track … has no subscriber" | No participant in the room speaks the track's target language, so nobody is entitled to the track | Have a participant with that language join. The status banner reports this as "Translation audio not reaching participants". |
| The agent logs the same warning although a listener is present | The listener's client failed to subscribe | Check the browser console for `trackSubscriptionFailed`; `useTranslatedTrackRetry` recovers the track automatically |
| The interpreter shows up in the participant list | A stale web build | `cd web && npm run build` — the filter is client-side only |
| The translation is produced but silent | The agent and the web client point at different LiveKit projects | Set the same `LIVEKIT_URL` / `NEXT_PUBLIC_LIVEKIT_URL` on both sides |

## Testing

```bash
uv run pytest -q      # 130 tests: test_config.py, test_routing.py, test_prompts.py, test_session_permissions.py
uv run ruff check .   # line length 100, rules: E, F, I, W, UP, B (web/ and docs/ excluded)

cd web && npm run build   # compiles the Next.js client and type-checks /api/token
```

Manual end-to-end check (two browsers, one `bn` speaker and one `en` listener):

1. Join the same room from both browsers, unmute the speaker.
2. The agent must not appear in either participant list, and the counter must read "2 people", not "3 people".
3. The listener must hear the speaker's English translation and see the speaker's row pulse while it plays.
4. The speaker must hear the listener's Bengali translation.
5. The status banner must show "Interpreter active" with the `BN → EN` chips.
