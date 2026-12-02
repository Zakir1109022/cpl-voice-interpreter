import { ScreenSharePresets, Track } from "livekit-client";
import type { RoomOptions, ScreenShareCaptureOptions, TrackPublishOptions } from "livekit-client";

export const TRANSLATED_TRACK_PREFIX = "translated-";

// Text on a shared screen needs pixels more than motion: cap capture at 1080p
// and 15 fps, and tell the encoder to keep detail sharp.
export const SCREEN_SHARE_CAPTURE: ScreenShareCaptureOptions = {
  audio: true,
  contentHint: "detail",
  resolution: { width: 1920, height: 1080, frameRate: 15 },
  // The sharer hears the interpretation in the meeting tab. Sharing that tab,
  // or the whole screen with system audio, would re-broadcast it to the room.
  selfBrowserSurface: "exclude",
  systemAudio: "exclude",
};

// The top layer carries full quality; the 360p/720p simulcast layers let a
// viewer on a weak connection drop to a softer picture instead of freezing.
export const SCREEN_SHARE_PUBLISH: TrackPublishOptions = {
  simulcast: true,
  screenShareEncoding: { maxBitrate: 3_500_000, maxFramerate: 15 },
  screenShareSimulcastLayers: [ScreenSharePresets.h360fps15, ScreenSharePresets.h720fps15],
};

// Adaptive stream measures the stage in physical pixels ("screen"), so a HiDPI
// viewer is sent the 1080p layer; at the default density of 1 the ~1000 CSS px
// stage only ever asks for 720p. Dynacast stops layers nobody watches.
export const ROOM_OPTIONS: RoomOptions = {
  adaptiveStream: { pixelDensity: "screen" },
  dynacast: true,
};

const SYSTEM_BLOCKED_MESSAGE =
  "Screen sharing is blocked by your system settings. Allow it and try again.";
const GENERIC_ERROR_MESSAGE = "Could not start screen sharing.";

// Code-unit order, not `localeCompare`: every client must order identities the
// same way whatever its locale, or clients disagree on who owns the stage.
function compareIdentity(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export type ShareCandidate = { identity: string; trackSid: string };

/**
 * The screen share that owns the stage.
 *
 * The share already on stage keeps it for as long as it is live, so a second
 * share started at the same moment never flips the stage. Only when nothing is
 * on stage is a new one chosen, by identity order so the choice is stable.
 */
export function pickStageShare(
  candidates: ShareCandidate[],
  currentSid: string | null,
): string | null {
  if (currentSid && candidates.some((candidate) => candidate.trackSid === currentSid)) {
    return currentSid;
  }
  const [first] = [...candidates].sort((a, b) => compareIdentity(a.identity, b.identity));
  return first?.trackSid ?? null;
}

/**
 * Whether the local Share button is locked.
 *
 * One share at a time: while someone else's share owns the stage, the button is
 * locked so a second share cannot push it off. A local participant who is
 * already sharing (they lost a simultaneous start) can always stop.
 */
export function isShareLocked(
  stageSharerIdentity: string | null,
  localIdentity: string,
  localSharing: boolean,
): boolean {
  if (localSharing) return false;
  return stageSharerIdentity !== null && stageSharerIdentity !== localIdentity;
}

/**
 * The remote sharer the local share must give way to, or null to keep sharing.
 *
 * Two shares can still go live together when both start within the network
 * delay. The one whose identity sorts later stops, so every client converges on
 * the same single share.
 */
export function shouldYieldShare(
  localIdentity: string,
  remoteSharerIdentities: string[],
): string | null {
  const [first] = remoteSharerIdentities
    .filter((identity) => compareIdentity(identity, localIdentity) < 0)
    .sort(compareIdentity);
  return first ?? null;
}

/**
 * Whether a remote audio publication is a raw voice the receiver must not hear.
 *
 * Microphones are muted so a participant hears only the interpretation. The
 * translated tracks and shared screen audio (e.g. a video in a shared tab) play.
 */
export function shouldMuteRawAudio(publication: {
  kind: Track.Kind;
  source: Track.Source;
  trackName?: string;
}): boolean {
  if (publication.kind !== Track.Kind.Audio) return false;
  if (publication.source === Track.Source.ScreenShareAudio) return false;
  return !publication.trackName?.startsWith(TRANSLATED_TRACK_PREFIX);
}

/**
 * The message to show when starting a screen share fails, or null for none.
 *
 * Chrome reports a cancelled share picker as `NotAllowedError`, the same as a
 * refusal, so only a block by the operating system is worth telling the user.
 */
export function screenShareErrorMessage(err: unknown): string | null {
  if (!(err instanceof Error)) return GENERIC_ERROR_MESSAGE;
  if (err.name === "AbortError") return null;
  if (err.name === "NotAllowedError") {
    return err.message.includes("system") ? SYSTEM_BLOCKED_MESSAGE : null;
  }
  return GENERIC_ERROR_MESSAGE;
}
