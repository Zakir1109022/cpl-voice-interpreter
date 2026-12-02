"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent } from "react";
import {
  LiveKitRoom,
  RoomAudioRenderer,
  useConnectionState,
  useIsSpeaking,
  useLocalParticipant,
  useParticipants,
  useRoomContext,
  useTracks,
  VideoTrack,
} from "@livekit/components-react";
import { ConnectionState, ParticipantKind, RoomEvent, Track, isAudioTrack } from "livekit-client";
import type {
  Participant,
  RemoteParticipant,
  RemoteTrackPublication,
} from "livekit-client";
import {
  ROOM_OPTIONS,
  SCREEN_SHARE_CAPTURE,
  SCREEN_SHARE_PUBLISH,
  TRANSLATED_TRACK_PREFIX,
  isShareLocked,
  pickStageShare,
  screenShareErrorMessage,
  shouldMuteRawAudio,
  shouldYieldShare,
} from "./screen-share";

// The shape `useTracks` returns for a concrete (non-placeholder) source.
type CameraTrackReference = ReturnType<typeof useTracks<[Track.Source.Camera]>>[number];
type ScreenShareTrackReference = ReturnType<typeof useTracks<[Track.Source.ScreenShare]>>[number];

const STATUS_TOPIC = "interpreter-status";

// How often the translated tracks are sampled for their audio level.
const SPEAKING_POLL_MS = 250;

// Mean-square amplitude above which the translated track counts as speech.
// Speech sits far above this; silence and low-level noise sit below it.
const SPEAKING_LEVEL_THRESHOLD = 0.0005;

/**
 * Source participant encoded in a translated track name.
 *
 * The agent names its translated tracks `translated-<target>-<source_identity>`.
 * The receiver unsubscribes from the source participant's raw microphone, so
 * the server clears that participant's speaking state for this receiver - the
 * translated track name is the only thing that says whose translation is
 * playing.
 */
function sourceIdentityOf(trackName: string | undefined): string | null {
  if (!trackName?.startsWith(TRANSLATED_TRACK_PREFIX)) return null;
  const remainder = trackName.slice(TRANSLATED_TRACK_PREFIX.length);
  const separator = remainder.indexOf("-");
  if (separator < 0) return null;
  const identity = remainder.slice(separator + 1).trim();
  return identity.length > 0 ? identity : null;
}

type Language = "bn" | "en" | "ja";
type PairCode = "bn-en" | "bn-ja" | "en-ja";
type StatusTone = "success" | "warning" | "error" | "info";

type InterpreterStatus = {
  type: string;
  message?: string;
  stage?: string;
  pair?: PairCode;
  source_language?: Language;
  target_language?: Language;
};

const LANGUAGE_INFO: Record<Language, { code: string; name: string; native: string }> = {
  en: { code: "EN", name: "English", native: "English" },
  bn: { code: "BN", name: "Bengali", native: "বাংলা" },
  ja: { code: "JA", name: "Japanese", native: "日本語" },
};

// One room runs exactly one pair; a participant picks one language and hears the
// other. Keep the same canonical order as the agent/token (bn < en < ja).
const PAIR_INFO: Record<PairCode, { languages: readonly [Language, Language]; label: string }> = {
  "bn-en": { languages: ["bn", "en"], label: "Bengali ⇄ English" },
  "bn-ja": { languages: ["bn", "ja"], label: "Bengali ⇄ Japanese" },
  "en-ja": { languages: ["en", "ja"], label: "English ⇄ Japanese" },
};
const PAIR_ORDER: readonly PairCode[] = ["bn-en", "bn-ja", "en-ja"];
const DEFAULT_PAIR: PairCode = "bn-en";

const STATUS_PRESENTATION: Record<string, { title: string; tone: StatusTone }> = {
  session_ready: { title: "Interpreter active", tone: "success" },
  language_error: { title: "Language needed", tone: "warning" },
  session_start_error: { title: "Interpreter could not start", tone: "error" },
  pipeline_error: { title: "Interpretation problem", tone: "error" },
  audio_not_audible: { title: "Translation audio not reaching participants", tone: "error" },
};

function isLanguage(value: unknown): value is Language {
  return value === "bn" || value === "en" || value === "ja";
}

function isPair(value: unknown): value is PairCode {
  return value === "bn-en" || value === "bn-ja" || value === "en-ja";
}

function languagesOf(pair: PairCode): readonly Language[] {
  return PAIR_INFO[pair].languages;
}

function languageOf(participant: Participant): Language | null {
  const value = participant.attributes?.language;
  return isLanguage(value) ? value : null;
}

function targetOf(language: Language, pair: PairCode): Language {
  const [first, second] = PAIR_INFO[pair].languages;
  return language === first ? second : first;
}

function displayNameOf(participant: Participant): string {
  const raw = (participant.name || participant.identity || "").trim();
  if (!raw) return "Participant";
  return raw.replace(/^agent-/, "AI ").replace(/[_-]+/g, " ");
}

function initialsOf(name: string): string {
  const parts = name.split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  return parts
    .slice(0, 2)
    .map((part) => part[0])
    .join("")
    .toUpperCase();
}

function connectionPresentation(state: ConnectionState): { label: string; tone: string } {
  switch (state) {
    case ConnectionState.Connected:
      return { label: "Connected", tone: "ok" };
    case ConnectionState.Connecting:
    case ConnectionState.Reconnecting:
    case ConnectionState.SignalReconnecting:
      return { label: "Connecting…", tone: "warn" };
    default:
      return { label: "Disconnected", tone: "off" };
  }
}

function IconMic({ off = false, size = 16 }: { off?: boolean; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M12 3.75a2.5 2.5 0 0 0-2.5 2.5v5a2.5 2.5 0 0 0 5 0v-5a2.5 2.5 0 0 0-2.5-2.5Z"
        stroke="currentColor"
        strokeWidth="1.6"
      />
      <path
        d="M5.5 11.25v.5a6.5 6.5 0 0 0 13 0v-.5M12 18.25v2.5"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
      {off && (
        <path
          d="M4.5 4.5l15 15"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
        />
      )}
    </svg>
  );
}

function IconCamera({ off = false, size = 16 }: { off?: boolean; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M3.5 8h3l1.6-2.2h7.8L17.5 8h3a1 1 0 0 1 1 1v8.5a1 1 0 0 1-1 1h-17a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1Z"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinejoin="round"
      />
      <circle cx="12" cy="13.2" r="3.1" stroke="currentColor" strokeWidth="1.6" />
      {off && (
        <path
          d="M4.5 4.5l15 15"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
        />
      )}
    </svg>
  );
}

function IconScreen({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect
        x="2.5"
        y="4"
        width="19"
        height="13"
        rx="1.5"
        stroke="currentColor"
        strokeWidth="1.6"
      />
      <path d="M8.5 20.5h7M12 17v3.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      <path
        d="M12 13.5V8m0 0-2.4 2.4M12 8l2.4 2.4"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function IconRoom() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M4 6.5h16a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1Z"
        stroke="currentColor"
        strokeWidth="1.6"
      />
      <path
        d="M8 12h8M8 15.5h5"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
    </svg>
  );
}

function IconSpark() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3Z"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function IconCheck() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="12" cy="12" r="8.5" stroke="currentColor" strokeWidth="1.5" />
      <path d="m8.6 12.3 2.3 2.3 4.5-4.9" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function IconWarning() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M12 4.6 20 19H4l8-14.4Z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
      <path d="M12 10v4" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
      <circle cx="12" cy="16.6" r="0.9" fill="currentColor" />
    </svg>
  );
}

function IconInfo() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="12" cy="12" r="8.5" stroke="currentColor" strokeWidth="1.5" />
      <path d="M12 11v5" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
      <circle cx="12" cy="8.2" r="0.95" fill="currentColor" />
    </svg>
  );
}

function statusIcon(tone: StatusTone) {
  if (tone === "success") return <IconCheck />;
  if (tone === "error") return <IconWarning />;
  if (tone === "warning") return <IconWarning />;
  return <IconInfo />;
}

/**
 * Retry the subscription to a translated track after the agent grants access.
 *
 * The interpreter agent publishes each translated track and then restricts it
 * to the participants whose language matches the track target. That grant can
 * reach the server a moment after the track appears, and a client that is
 * denied a track does not retry on its own: the SDK gives up and fires
 * `trackSubscriptionFailed`, leaving the participant silent even though the
 * translation was produced. Re-requesting the subscription after a short
 * delay recovers the track once the grant is in place.
 */
function useTranslatedTrackRetry() {
  const room = useRoomContext();

  useEffect(() => {
    if (!room) return;

    const retryTimers = new Map<string, ReturnType<typeof setTimeout>>();

    const retry = (participant: RemoteParticipant, trackSid: string, attempt: number) => {
      const publication = participant.getTrackPublicationBySid(trackSid);
      if (!publication) return;

      const delay = Math.min(500 * 2 ** attempt, 5000);
      const timer = setTimeout(() => {
        retryTimers.delete(trackSid);
        if (publication.isSubscribed) return;
        try {
          publication.setSubscribed(true);
        } catch {
          return;
        }
        if (attempt < 6) {
          retry(participant, trackSid, attempt + 1);
        }
      }, delay);
      retryTimers.set(trackSid, timer);
    };

    const handleFailed = (trackSid: string, participant?: RemoteParticipant) => {
      if (!participant) return;
      const publication = participant.getTrackPublicationBySid(trackSid);
      if (!publication) return;
      if (!publication.trackName?.startsWith(TRANSLATED_TRACK_PREFIX)) return;
      if (retryTimers.has(trackSid)) return;
      retry(participant, trackSid, 0);
    };

    room.on(RoomEvent.TrackSubscriptionFailed, handleFailed);

    // The agent's grant for a track can land after the client first tried to
    // subscribe to it. The client does not retry on its own, so re-request the
    // subscription when the translated track is published and whenever a
    // translated track is still not subscribed.
    const resubscribeUnsubscribed = () => {
      for (const participant of room.remoteParticipants.values()) {
        for (const publication of participant.trackPublications.values()) {
          if (!publication.trackName?.startsWith(TRANSLATED_TRACK_PREFIX)) continue;
          if (publication.isSubscribed) continue;
          if (retryTimers.has(publication.trackSid)) continue;
          retry(participant, publication.trackSid, 0);
        }
      }
    };

    const handlePublished = (publication: RemoteTrackPublication, participant?: RemoteParticipant) => {
      if (!participant) return;
      if (!publication.trackName?.startsWith(TRANSLATED_TRACK_PREFIX)) return;
      retry(participant, publication.trackSid, 0);
    };

    room.on(RoomEvent.TrackPublished, handlePublished);
    room.on(RoomEvent.ParticipantConnected, resubscribeUnsubscribed);
    room.on(RoomEvent.Connected, resubscribeUnsubscribed);

    return () => {
      room.off(RoomEvent.TrackSubscriptionFailed, handleFailed);
      room.off(RoomEvent.TrackPublished, handlePublished);
      room.off(RoomEvent.ParticipantConnected, resubscribeUnsubscribed);
      room.off(RoomEvent.Connected, resubscribeUnsubscribed);
      for (const timer of retryTimers.values()) {
        clearTimeout(timer);
      }
      retryTimers.clear();
    };
  }, [room]);
}

/**
 * Keep the raw microphone audio of the other participants out of the speakers.
 *
 * The interpreter agent publishes one translated track per source participant
 * named `translated-<lang>-<source_identity>`, and that track is the only audio
 * the local participant should hear. LiveKit plays every subscribed remote audio
 * track, so without this the local participant also hears the other participant's
 * untranslated speech on top of the interpretation.
 *
 * Only the remote participants' own microphone tracks are muted. The agent's
 * translated tracks stay subscribed, and the agent keeps its own subscription
 * to the source microphone, which is what the speech recognition needs.
 * Shared screen audio also stays subscribed, so a video played in a shared tab
 * is heard; the agent never translates it (it listens to microphones only).
 *
 * Side effect: the LiveKit server clears a publisher's speaking state for a
 * subscriber that unsubscribes from it, so the muted speaker stops pulsing here.
 * `useTranslatedSpeaking` restores the talking effect from the translated
 * track's own audio level.
 */
function useOnlyTranslatedAudio() {
  const room = useRoomContext();

  useEffect(() => {
    if (!room) return;

    const muteRawAudio = () => {
      for (const participant of room.remoteParticipants.values()) {
        if (participant.kind === ParticipantKind.AGENT) continue;
        for (const publication of participant.trackPublications.values()) {
          if (!shouldMuteRawAudio(publication)) continue;
          if (!publication.isSubscribed) continue;
          try {
            publication.setSubscribed(false);
          } catch {
            // Unsubscribing is best-effort; a failure only leaves the raw
            // audio audible, it never breaks the translated track.
          }
        }
      }
    };

    const handlePublished = (publication: RemoteTrackPublication, participant?: RemoteParticipant) => {
      if (!participant) return;
      if (participant.kind === ParticipantKind.AGENT) return;
      if (!shouldMuteRawAudio(publication)) return;
      try {
        publication.setSubscribed(false);
      } catch {
        return;
      }
    };

    room.on(RoomEvent.TrackPublished, handlePublished);
    room.on(RoomEvent.ParticipantConnected, muteRawAudio);
    room.on(RoomEvent.Connected, muteRawAudio);
    muteRawAudio();

    return () => {
      room.off(RoomEvent.TrackPublished, handlePublished);
      room.off(RoomEvent.ParticipantConnected, muteRawAudio);
      room.off(RoomEvent.Connected, muteRawAudio);
    };
  }, [room]);
}

/**
 * Report who is talking from the translated tracks, not from the server's
 * active-speaker state.
 *
 * The receiver is unsubscribed from the other participants' raw microphones,
 * and the server reacts to that: when a participant unsubscribes from a
 * publisher, the server sends a speaker update that clears that publisher's
 * speaking state for this receiver
 * (`livekit-server` `pkg/rtc/room.go`, `onSubscribeStatusChanged`). The
 * participant therefore stops showing a talking effect even though their
 * translation is playing.
 *
 * The translated track carries the audio that is actually audible, so its own
 * level is the truthful signal. `totalAudioEnergy` is the cumulative sum of
 * squared samples and `totalSamplesDuration` the cumulative duration; the
 * ratio of their deltas is the mean-square amplitude, which is well above zero
 * while speech plays and near zero in silence.
 */
function useTranslatedSpeaking(): Set<string> {
  const room = useRoomContext();
  const [speaking, setSpeaking] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    if (!room) return;

    // previous cumulative counters, keyed by track sid
    const previous = new Map<string, { energy: number; duration: number }>();
    let timer: ReturnType<typeof setInterval> | undefined;
    let cancelled = false;

    const poll = async () => {
      if (cancelled) return;
      const active = new Set<string>();

      for (const participant of room.remoteParticipants.values()) {
        if (participant.kind !== ParticipantKind.AGENT) continue;
        for (const publication of participant.trackPublications.values()) {
          if (publication.kind !== Track.Kind.Audio) continue;
          const identity = sourceIdentityOf(publication.trackName);
          if (!identity) continue;
          const track = publication.track;
          if (!isAudioTrack(track)) continue;

          let stats;
          try {
            stats = await track.getReceiverStats();
          } catch {
            continue;
          }
          if (!stats) continue;

          const energy = stats.totalAudioEnergy ?? 0;
          const duration = stats.totalSamplesDuration ?? 0;
          const before = previous.get(publication.trackSid);
          previous.set(publication.trackSid, { energy, duration });

          if (!before) continue; // first sample, no delta yet
          const deltaEnergy = energy - before.energy;
          const deltaDuration = duration - before.duration;
          if (deltaDuration <= 0) continue;

          // mean-square amplitude of the samples that arrived in this window
          const level = deltaEnergy / deltaDuration;
          if (level > SPEAKING_LEVEL_THRESHOLD) {
            active.add(identity);
          }
        }
      }

      if (cancelled) return;
      setSpeaking((current) => {
        if (current.size === active.size && [...active].every((id) => current.has(id))) {
          return current;
        }
        return active;
      });
    };

    timer = setInterval(() => {
      void poll();
    }, SPEAKING_POLL_MS);
    void poll();

    return () => {
      cancelled = true;
      if (timer) clearInterval(timer);
      previous.clear();
    };
  }, [room]);

  return speaking;
}

/**
 * The camera tracks of the people in the room.
 *
 * `useTracks` walks every participant in the room, including the interpreter agent.
 * The agent never publishes a camera track - its `room_io` options leave
 * `video_input` disabled - so the filter is belt-and-braces: the interpreter must
 * never show up in the video grid either.
 */
function useCameraTracks(): CameraTrackReference[] {
  const tracks = useTracks([Track.Source.Camera], { onlySubscribed: true });
  return useMemo(
    () => tracks.filter((track) => track.participant.kind !== ParticipantKind.AGENT),
    [tracks],
  );
}

/**
 * The screen share that owns the stage, or null when nobody shares.
 *
 * The share on stage keeps it for as long as it is live (`pickStageShare`), so
 * a second share started at the same moment never flips the stage. The agent is
 * filtered out like it is for cameras.
 */
function useStageShare(): ScreenShareTrackReference | null {
  const tracks = useTracks([Track.Source.ScreenShare], { onlySubscribed: true });
  const lastSid = useRef<string | null>(null);
  const humans = tracks.filter(
    (track) => track.participant.kind !== ParticipantKind.AGENT && track.publication.trackSid,
  );
  const pickedSid = pickStageShare(
    humans.map((track) => ({
      identity: track.participant.identity,
      trackSid: track.publication.trackSid,
    })),
    lastSid.current,
  );

  useEffect(() => {
    lastSid.current = pickedSid;
  }, [pickedSid]);

  return humans.find((track) => track.publication.trackSid === pickedSid) ?? null;
}

/**
 * The people other than the local participant who are publishing a screen share.
 *
 * Unlike the stage, this does not wait for the share to be subscribed: the
 * yield rule must react as soon as a competing share is announced.
 */
function useRemoteSharers(localIdentity: string): Participant[] {
  const tracks = useTracks([Track.Source.ScreenShare], { onlySubscribed: false });
  return useMemo(
    () =>
      tracks
        .map((track) => track.participant)
        .filter(
          (participant) =>
            participant.kind !== ParticipantKind.AGENT && participant.identity !== localIdentity,
        ),
    [tracks, localIdentity],
  );
}

function ScreenShareStage({
  trackRef,
  cameraTracks,
  localIdentity,
  speakingByTranslation,
}: {
  trackRef: ScreenShareTrackReference;
  cameraTracks: CameraTrackReference[];
  localIdentity: string;
  speakingByTranslation: Set<string>;
}) {
  const isLocal = trackRef.participant.identity === localIdentity;
  const label = isLocal ? "You are sharing" : `${displayNameOf(trackRef.participant)} is sharing`;
  return (
    <div className="stage-share-layout">
      <figure className="stage-share">
        {/* `contain`, not `cover`: a cropped slide hides text. */}
        <VideoTrack trackRef={trackRef} className="stage-share-media" />
        <figcaption className="stage-share-label">
          <IconScreen size={14} />
          {label}
        </figcaption>
      </figure>
      {cameraTracks.length > 0 && (
        <div className="stage-strip" aria-label="Cameras">
          {cameraTracks.map((cameraRef) => (
            <VideoTile
              key={cameraRef.participant.identity}
              trackRef={cameraRef}
              localIdentity={localIdentity}
              speaking={speakingByTranslation.has(cameraRef.participant.identity)}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function VideoTile({
  trackRef,
  localIdentity,
  speaking,
}: {
  trackRef: CameraTrackReference;
  localIdentity: string;
  speaking: boolean;
}) {
  const name = displayNameOf(trackRef.participant);
  const isLocal = trackRef.participant.identity === localIdentity;
  const micOn = trackRef.participant.isMicrophoneEnabled;
  return (
    <figure className={`video-tile${speaking ? " video-tile--speaking" : ""}`}>
      <VideoTrack trackRef={trackRef} className="video-tile-media" />
      <div className="video-tile-foot">
        <span className="video-tile-name">
          {name}
          {isLocal && <span className="chip chip--you">You</span>}
        </span>
        <span className={`video-tile-mic${micOn ? "" : " video-tile-mic--off"}`}>
          <IconMic off={!micOn} size={14} />
          <span className="sr-only">{micOn ? "Microphone on" : "Microphone muted"}</span>
        </span>
      </div>
    </figure>
  );
}

function useInterpreterStatus() {
  const room = useRoomContext();
  const [status, setStatus] = useState<InterpreterStatus | null>(null);

  useEffect(() => {
    if (!room) return;
    const handleData = (
      payload: Uint8Array,
      participant?: RemoteParticipant,
      _kind?: unknown,
      topic?: string,
    ) => {
      if (topic && topic !== STATUS_TOPIC) return;
      if (participant?.identity === room.localParticipant.identity) return;
      try {
        const parsed = JSON.parse(new TextDecoder().decode(payload));
        if (parsed && typeof parsed === "object" && typeof parsed.type === "string") {
          setStatus(parsed as InterpreterStatus);
        }
      } catch {
        return;
      }
    };
    room.on(RoomEvent.DataReceived, handleData);
    return () => {
      room.off(RoomEvent.DataReceived, handleData);
    };
  }, [room]);

  return status;
}

function ParticipantRow({
  participant,
  isLocal,
  pair,
  speakingByTranslation,
}: {
  participant: Participant;
  isLocal: boolean;
  pair: PairCode;
  speakingByTranslation: boolean;
}) {
  const serverSpeaking = useIsSpeaking(participant);
  // The translated track is the audio the local participant actually hears,
  // so it decides the talking effect. The server's own active-speaker state
  // is cleared once this client unsubscribes from the raw microphone.
  const speaking = speakingByTranslation || serverSpeaking;
  const language = languageOf(participant);
  const name = displayNameOf(participant);
  const micOn = participant.isMicrophoneEnabled;
  const avatarVariant = language ?? "unknown";

  const subtitle = language
    ? isLocal
      ? `Speaks ${LANGUAGE_INFO[language].name} · hears ${LANGUAGE_INFO[targetOf(language, pair)].name}`
      : `Hears ${LANGUAGE_INFO[targetOf(language, pair)].name}`
    : "Waiting for a language selection";

  return (
    <li className={`roster-row${speaking ? " roster-row--speaking" : ""}`}>
      <span className={`roster-avatar roster-avatar--${avatarVariant}`}>
        {initialsOf(name)}
        <span className="roster-avatar-ring" aria-hidden="true" />
      </span>
      <div className="roster-body">
        <div className="roster-line">
          <span className="roster-name">{name}</span>
          {isLocal && <span className="chip chip--you">You</span>}
          {speaking && (
            <span className="speak-bars" role="img" aria-label={`${name} is speaking`}>
              <span />
              <span />
              <span />
            </span>
          )}
        </div>
        <div className="roster-sub">
          {language ? (
            <>
              <span className={`chip chip--${language}`}>
                {LANGUAGE_INFO[language].code} · {LANGUAGE_INFO[language].native}
              </span>
              <span className="roster-sub-text">{subtitle}</span>
            </>
          ) : (
            <span className="chip chip--warn">No language</span>
          )}
        </div>
      </div>
      <span className={`mic-state${micOn ? "" : " mic-state--off"}`}>
        <IconMic off={!micOn} />
        <span className="sr-only">{micOn ? "Microphone on" : "Microphone muted"}</span>
      </span>
    </li>
  );
}

function RoomContent() {
  const room = useRoomContext();
  const participants = useParticipants();
  const local = useLocalParticipant();
  const connectionState = useConnectionState();
  const status = useInterpreterStatus();
  useTranslatedTrackRetry();
  useOnlyTranslatedAudio();
  const speakingByTranslation = useTranslatedSpeaking();
  const cameraTracks = useCameraTracks();
  const stageShare = useStageShare();
  const [micBusy, setMicBusy] = useState(false);
  const [micError, setMicError] = useState<string | null>(null);
  const [cameraBusy, setCameraBusy] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [screenShareBusy, setScreenShareBusy] = useState(false);
  const [screenShareError, setScreenShareError] = useState<string | null>(null);

  const localIdentity = local.localParticipant.identity;
  const micOn = local.isMicrophoneEnabled;
  const cameraOn = local.isCameraEnabled;
  const screenShareOn = local.isScreenShareEnabled;
  const remoteSharers = useRemoteSharers(localIdentity);
  const otherSharer =
    stageShare && stageShare.participant.identity !== localIdentity
      ? stageShare.participant
      : null;
  const dockHint = otherSharer
    ? `${displayNameOf(otherSharer)} is sharing their screen`
    : screenShareOn
      ? "You are sharing your screen."
      : micOn
        ? "Your voice is being interpreted for the room."
        : "You are muted. Unmute to speak and be interpreted.";
  const connection = connectionPresentation(connectionState);

  const localPair = local.localParticipant.attributes?.pair;
  const pair: PairCode = isPair(localPair)
    ? localPair
    : status?.pair && isPair(status.pair)
      ? status.pair
      : DEFAULT_PAIR;

  // The interpreter agent is a participant in the room but not a person in the
  // meeting: it runs in the background and only its translated audio is played.
  // It stays out of the participant list and out of the people counter.
  //
  // The agent cannot be hidden at the LiveKit level: a participant with the
  // `hidden` grant is never announced to other participants, so the client
  // never learns about its translated tracks and no audio is rendered.
  const humans = useMemo(
    () => participants.filter((participant) => participant.kind !== ParticipantKind.AGENT),
    [participants],
  );

  const ordered = useMemo(() => {
    const rank = (participant: Participant) => (participant.identity === localIdentity ? 0 : 1);
    return [...humans].sort((a, b) => {
      const delta = rank(a) - rank(b);
      return delta !== 0 ? delta : displayNameOf(a).localeCompare(displayNameOf(b));
    });
  }, [humans, localIdentity]);

  const others = ordered.filter((participant) => participant.identity !== localIdentity);
  const presentation = status
    ? STATUS_PRESENTATION[status.type] ?? { title: status.type, tone: "info" as StatusTone }
    : null;

  // The agent publishes one translated track per source participant. A track
  // only becomes audible once a participant whose language matches the track
  // target subscribes to it, so a room where nobody speaks the target language
  // stays silent even though the translation is produced.
  const localLanguage: Language = languageOf(local.localParticipant) ?? languagesOf(pair)[0];
  const targetLanguage = targetOf(localLanguage, pair);
  const hasTargetLanguageListener = ordered.some(
    (participant) =>
      participant.identity !== localIdentity && languageOf(participant) === targetLanguage,
  );

  const statusDetail =
    status?.type === "session_ready" && status.source_language && status.target_language
      ? `You speak ${LANGUAGE_INFO[status.source_language].name} and hear ${LANGUAGE_INFO[status.target_language].name}.`
      : status?.message;

  const toggleMicrophone = async () => {
    setMicBusy(true);
    setMicError(null);
    try {
      await local.localParticipant.setMicrophoneEnabled(!micOn);
    } catch (err) {
      setMicError(
        err instanceof Error && err.name === "NotAllowedError"
          ? "Microphone permission was denied. Allow it in your browser and try again."
          : "Could not start the microphone.",
      );
    } finally {
      setMicBusy(false);
    }
  };

  const toggleCamera = async () => {
    setCameraBusy(true);
    setCameraError(null);
    try {
      await local.localParticipant.setCameraEnabled(!cameraOn);
    } catch (err) {
      setCameraError(
        err instanceof Error && err.name === "NotAllowedError"
          ? "Camera permission was denied. Allow it in your browser and try again."
          : "Could not start the camera.",
      );
    } finally {
      setCameraBusy(false);
    }
  };

  // Two shares started within the network delay both go live. The sharer whose
  // identity sorts later stops, so every client ends up showing the same one.
  const yieldTo = screenShareOn
    ? shouldYieldShare(
        localIdentity,
        remoteSharers.map((participant) => participant.identity),
      )
    : null;
  const yieldToName = yieldTo
    ? displayNameOf(remoteSharers.find((participant) => participant.identity === yieldTo)!)
    : null;
  useEffect(() => {
    if (!yieldToName) return;
    setScreenShareError(`${yieldToName} started sharing at the same time, so their screen is shown.`);
    local.localParticipant.setScreenShareEnabled(false).catch(() => {
      setScreenShareError("Could not stop screen sharing. Press Stop sharing.");
    });
  }, [yieldToName, local.localParticipant]);

  // Starting is split into pick-then-publish so the lock is checked again after
  // the browser picker closes: someone may have started sharing while it was open.
  const startScreenShare = async () => {
    const tracks = await local.localParticipant.createScreenTracks(SCREEN_SHARE_CAPTURE);
    const firstSharer = [...(room?.remoteParticipants.values() ?? [])].find(
      (participant) =>
        participant.kind !== ParticipantKind.AGENT &&
        participant.isScreenShareEnabled,
    );
    if (firstSharer) {
      tracks.forEach((track) => track.stop());
      setScreenShareError(`${displayNameOf(firstSharer)} started sharing first.`);
      return;
    }
    try {
      for (const track of tracks) {
        await local.localParticipant.publishTrack(track, SCREEN_SHARE_PUBLISH);
      }
    } catch (err) {
      // Undo a half-published share (video out, audio failed) before reporting.
      await Promise.allSettled(
        tracks.map((track) => local.localParticipant.unpublishTrack(track)),
      );
      tracks.forEach((track) => track.stop());
      throw err;
    }
  };

  const toggleScreenShare = async () => {
    setScreenShareBusy(true);
    setScreenShareError(null);
    try {
      if (screenShareOn) {
        await local.localParticipant.setScreenShareEnabled(false);
      } else {
        await startScreenShare();
      }
    } catch (err) {
      setScreenShareError(
        screenShareOn ? "Could not stop screen sharing." : screenShareErrorMessage(err),
      );
    } finally {
      setScreenShareBusy(false);
    }
  };

  return (
    <div className="console">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">
            <IconSpark />
          </span>
          <div className="brand-copy">
            <h1 className="brand-title">Meeting Interpreter</h1>
            <p className="brand-sub">Live {PAIR_INFO[pair].label} interpretation</p>
          </div>
        </div>
        <div className="topbar-meta">
          {room?.name && (
            <span className="pill">
              <IconRoom />
              {room.name}
            </span>
          )}
          <span className={`pill pill--${connection.tone}`}>
            <span className="dot" />
            {connection.label}
          </span>
        </div>
      </header>

      {presentation && status && (
        <div className={`status status--${presentation.tone}`} role="status" aria-live="polite">
          <span className="status-icon" aria-hidden="true">
            {statusIcon(presentation.tone)}
          </span>
          <div className="status-body">
            <div className="status-title">
              {presentation.title}
              {status.source_language && status.target_language && (
                <>
                  <span className={`chip chip--${status.source_language}`}>
                    {LANGUAGE_INFO[status.source_language].code}
                  </span>
                  <span aria-hidden="true">→</span>
                  <span className={`chip chip--${status.target_language}`}>
                    {LANGUAGE_INFO[status.target_language].code}
                  </span>
                </>
              )}
            </div>
            {statusDetail && <p className="status-text">{statusDetail}</p>}
            {status.type === "pipeline_error" && status.stage && (
              <p className="status-raw">stage: {status.stage}</p>
            )}
          </div>
        </div>
      )}

      <div className="console-body">
        <section className="stage" aria-label="Meeting stage">
          {stageShare ? (
            <ScreenShareStage
              trackRef={stageShare}
              cameraTracks={cameraTracks}
              localIdentity={localIdentity}
              speakingByTranslation={speakingByTranslation}
            />
          ) : cameraTracks.length > 0 ? (
            <div className="stage-grid">
              {cameraTracks.map((trackRef) => (
                <VideoTile
                  key={trackRef.participant.identity}
                  trackRef={trackRef}
                  localIdentity={localIdentity}
                  speaking={speakingByTranslation.has(trackRef.participant.identity)}
                />
              ))}
            </div>
          ) : (
            <div className="stage-empty">
              <span className="stage-empty-mark" aria-hidden="true">
                <IconCamera size={26} />
              </span>
              <p className="stage-empty-title">No video yet</p>
              <p className="stage-empty-text">
                Turn your camera on to join the conversation on video. Audio interpretation
                works either way.
              </p>
            </div>
          )}

          <div className="dock">
            <div className="dock-group">
              <button
                type="button"
                className={`dock-btn${micOn ? " dock-btn--live" : ""}`}
                onClick={toggleMicrophone}
                disabled={micBusy || connectionState !== ConnectionState.Connected}
                aria-pressed={micOn}
                title={micOn ? "Mute microphone" : "Unmute microphone"}
              >
                <span className="dock-btn-icon">
                  <IconMic off={!micOn} size={20} />
                </span>
                <span className="dock-btn-label">
                  {micBusy ? "Please wait…" : micOn ? "Mute" : "Unmute"}
                </span>
              </button>
              <button
                type="button"
                className={`dock-btn${cameraOn ? " dock-btn--live" : ""}`}
                onClick={toggleCamera}
                disabled={cameraBusy || connectionState !== ConnectionState.Connected}
                aria-pressed={cameraOn}
                title={cameraOn ? "Turn camera off" : "Turn camera on"}
              >
                <span className="dock-btn-icon">
                  <IconCamera off={!cameraOn} size={20} />
                </span>
                <span className="dock-btn-label">
                  {cameraBusy ? "Please wait…" : cameraOn ? "Stop video" : "Start video"}
                </span>
              </button>
              <button
                type="button"
                className={`dock-btn${screenShareOn ? " dock-btn--live" : ""}`}
                onClick={toggleScreenShare}
                disabled={
                  screenShareBusy ||
                  isShareLocked(
                    stageShare?.participant.identity ?? null,
                    localIdentity,
                    screenShareOn,
                  ) ||
                  connectionState !== ConnectionState.Connected
                }
                aria-pressed={screenShareOn}
                title={screenShareOn ? "Stop sharing your screen" : "Share your screen"}
              >
                <span className="dock-btn-icon">
                  <IconScreen size={20} />
                </span>
                <span className="dock-btn-label">
                  {screenShareBusy ? "Please wait…" : screenShareOn ? "Stop sharing" : "Share screen"}
                </span>
              </button>
            </div>
            <p className="dock-hint">{dockHint}</p>
          </div>

          {(micError || cameraError || screenShareError) && (
            <p className="error-text">{micError ?? cameraError ?? screenShareError}</p>
          )}
        </section>

        <aside className="roster" aria-label="Participants">
          <div className="roster-head">
            <h2 className="section-label">Participants</h2>
            <span className="counter">
              {ordered.length} {ordered.length === 1 ? "person" : "people"}
            </span>
          </div>
          <ul className="roster-list">
            {ordered.map((participant) => (
              <ParticipantRow
                key={participant.identity}
                participant={participant}
                isLocal={participant.identity === localIdentity}
                pair={pair}
                speakingByTranslation={speakingByTranslation.has(participant.identity)}
              />
            ))}
          </ul>
          {others.length === 0 && (
            <p className="roster-note">
              You are the only person here. Share the room name so others can join.
            </p>
          )}
          {others.length > 0 && !hasTargetLanguageListener && (
            <p className="roster-note roster-note--warn">
              Nobody in this room speaks {LANGUAGE_INFO[targetOf(localLanguage, pair)].name} yet.
              The translation is produced but nobody can hear it until a{" "}
              {LANGUAGE_INFO[targetOf(localLanguage, pair)].name} speaker joins.
            </p>
          )}
          <div className="roster-foot">
            <span>You hear the interpretation and shared screen audio — raw voices are muted.</span>
            <span>The interpreter runs in the background.</span>
            <span>Signed in as {displayNameOf(local.localParticipant)}</span>
          </div>
        </aside>
      </div>

      <RoomAudioRenderer />
    </div>
  );
}

export default function Home() {
  const [identity, setIdentity] = useState("");
  const [pair, setPair] = useState<PairCode>(DEFAULT_PAIR);
  const [language, setLanguage] = useState<Language>(languagesOf(DEFAULT_PAIR)[0]);
  const [token, setToken] = useState<string | null>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const identityInput = useRef<HTMLInputElement>(null);

  const livekitUrl = useMemo(() => {
    if (url) return url;
    return process.env.NEXT_PUBLIC_LIVEKIT_URL || "";
  }, [url]);

  const changePair = (next: PairCode) => {
    setPair(next);
    const options = languagesOf(next);
    if (!options.includes(language)) setLanguage(options[0]);
  };

  const languageOptions = languagesOf(pair);

  const onJoinSubmit = (event: FormEvent) => {
    event.preventDefault();
    void fetchToken();
  };

  const fetchToken = async () => {
    const entered = (identityInput.current?.value ?? identity).trim();
    if (!entered) {
      setError("Enter an identity to join.");
      return;
    }
    setError(null);
    setLoading(true);
    try {
      const res = await fetch("/api/token", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ identity: entered, language, pair }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || `Token request failed (${res.status})`);
      }
      const data = await res.json();
      setToken(data.token);
      if (data.url) setUrl(data.url);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to fetch token");
    } finally {
      setLoading(false);
    }
  };

  if (token && livekitUrl) {
    return (
      <main>
        <LiveKitRoom
          token={token}
          serverUrl={livekitUrl}
          connect={true}
          options={ROOM_OPTIONS}
          data-lk-theme="default"
          style={{ width: "100%" }}
        >
          <RoomContent />
        </LiveKitRoom>
      </main>
    );
  }

  return (
    <main>
      <form onSubmit={onJoinSubmit} className="join">
        <div className="join-head">
          <span className="brand-mark" aria-hidden="true">
            <IconSpark />
          </span>
          <div className="brand-copy">
            <h1 className="brand-title">Join Meeting</h1>
            <p className="brand-sub">Live interpretation for the room</p>
          </div>
        </div>

        <label className="field">
          <span className="section-label">Identity</span>
          <input
            ref={identityInput}
            value={identity}
            onChange={(e) => setIdentity(e.target.value)}
            placeholder="e.g. alice"
            className="input"
          />
        </label>

        <label className="field">
          <span className="section-label">Language pair</span>
          <select
            value={pair}
            onChange={(e) => changePair(e.target.value as PairCode)}
            className="input"
          >
            {PAIR_ORDER.map((option) => (
              <option key={option} value={option}>
                {PAIR_INFO[option].label}
              </option>
            ))}
          </select>
        </label>

        <label className="field">
          <span className="section-label">Your language</span>
          <select
            value={language}
            onChange={(e) => setLanguage(e.target.value as Language)}
            className="input"
          >
            {languageOptions.map((option) => (
              <option key={option} value={option}>
                {LANGUAGE_INFO[option].name} (will receive{" "}
                {LANGUAGE_INFO[targetOf(option, pair)].name} translation)
              </option>
            ))}
          </select>
        </label>

        <button type="submit" className="btn btn--primary join-submit" disabled={loading}>
          {loading ? "Joining…" : "Join Room"}
        </button>
        {error && <p className="error-text join-error">{error}</p>}
      </form>
    </main>
  );
}
