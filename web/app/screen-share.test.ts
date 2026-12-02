import { describe, expect, it } from "vitest";
import { Track } from "livekit-client";
import {
  SCREEN_SHARE_CAPTURE,
  ROOM_OPTIONS,
  SCREEN_SHARE_PUBLISH,
  isShareLocked,
  pickStageShare,
  screenShareErrorMessage,
  shouldMuteRawAudio,
  shouldYieldShare,
} from "./screen-share";

const alice = { identity: "alice", trackSid: "TR_a" };
const bob = { identity: "bob", trackSid: "TR_b" };

describe("pickStageShare", () => {
  it("returns null when nobody shares", () => {
    expect(pickStageShare([], null)).toBeNull();
  });

  it("keeps the current share while it is live", () => {
    expect(pickStageShare([alice, bob], "TR_b")).toBe("TR_b");
  });

  it("picks by identity order when nothing is on stage", () => {
    expect(pickStageShare([bob, alice], null)).toBe("TR_a");
  });

  it("moves on when the current share is gone", () => {
    expect(pickStageShare([bob], "TR_a")).toBe("TR_b");
  });
});

describe("shouldMuteRawAudio", () => {
  it("mutes a microphone", () => {
    expect(
      shouldMuteRawAudio({
        kind: Track.Kind.Audio,
        source: Track.Source.Microphone,
        trackName: "mic",
      }),
    ).toBe(true);
  });

  it("plays shared screen audio", () => {
    expect(
      shouldMuteRawAudio({ kind: Track.Kind.Audio, source: Track.Source.ScreenShareAudio }),
    ).toBe(false);
  });

  it("plays translated audio", () => {
    expect(
      shouldMuteRawAudio({
        kind: Track.Kind.Audio,
        source: Track.Source.Microphone,
        trackName: "translated-en-alice",
      }),
    ).toBe(false);
  });

  it("ignores video", () => {
    expect(
      shouldMuteRawAudio({ kind: Track.Kind.Video, source: Track.Source.ScreenShare }),
    ).toBe(false);
  });

  it("mutes audio of unknown source", () => {
    expect(shouldMuteRawAudio({ kind: Track.Kind.Audio, source: Track.Source.Unknown })).toBe(
      true,
    );
  });
});

const domError = (name: string, message = "") => Object.assign(new Error(message), { name });

describe("screenShareErrorMessage", () => {
  it("is silent when the picker is cancelled", () => {
    expect(
      screenShareErrorMessage(domError("NotAllowedError", "Permission denied by user")),
    ).toBeNull();
  });

  it("is silent on AbortError", () => {
    expect(screenShareErrorMessage(domError("AbortError"))).toBeNull();
  });

  it("explains a system-level block", () => {
    expect(
      screenShareErrorMessage(domError("NotAllowedError", "Permission denied by system")),
    ).toBe("Screen sharing is blocked by your system settings. Allow it and try again.");
  });

  it("falls back to a generic message", () => {
    expect(screenShareErrorMessage(new Error("boom"))).toBe("Could not start screen sharing.");
  });
});

describe("quality options", () => {
  it("captures 1080p/15 text-tuned with audio", () => {
    expect(SCREEN_SHARE_CAPTURE).toMatchObject({
      audio: true,
      contentHint: "detail",
      resolution: { width: 1920, height: 1080, frameRate: 15 },
    });
  });

  it("publishes a 3.5 Mbps top layer with 360p/720p simulcast", () => {
    expect(SCREEN_SHARE_PUBLISH.simulcast).toBe(true);
    expect(SCREEN_SHARE_PUBLISH.screenShareEncoding).toEqual({
      maxBitrate: 3_500_000,
      maxFramerate: 15,
    });
    expect(SCREEN_SHARE_PUBLISH.screenShareSimulcastLayers?.map((preset) => preset.height)).toEqual(
      [360, 720],
    );
  });
});

describe("isShareLocked", () => {
  it("is unlocked when nobody shares", () => {
    expect(isShareLocked(null, "me", false)).toBe(false);
  });

  it("locks while someone else's share owns the stage", () => {
    expect(isShareLocked("alice", "me", false)).toBe(true);
  });

  it("stays unlocked for the sharer on stage", () => {
    expect(isShareLocked("me", "me", true)).toBe(false);
  });

  it("lets a sharer who lost the stage stop their own share", () => {
    expect(isShareLocked("alice", "me", true)).toBe(false);
  });
});

describe("identity ordering", () => {
  it("orders identities by code unit, the same on every client locale", () => {
    const upper = { identity: "Zed", trackSid: "TR_z" };
    const lower = { identity: "bob", trackSid: "TR_b" };
    expect(pickStageShare([lower, upper], null)).toBe("TR_z");
  });
});

describe("shouldYieldShare", () => {
  it("keeps sharing when nobody else shares", () => {
    expect(shouldYieldShare("me", [])).toBeNull();
  });

  it("yields to a simultaneous sharer whose identity sorts first", () => {
    expect(shouldYieldShare("mia", ["zoe", "alice"])).toBe("alice");
  });

  it("keeps sharing when every other sharer sorts after", () => {
    expect(shouldYieldShare("alice", ["bob", "zoe"])).toBeNull();
  });
});

describe("capture safety", () => {
  it("excludes the meeting tab and system audio so the interpretation is not re-broadcast", () => {
    expect(SCREEN_SHARE_CAPTURE).toMatchObject({
      selfBrowserSurface: "exclude",
      systemAudio: "exclude",
    });
  });
});

describe("ROOM_OPTIONS", () => {
  it("asks for layers in physical pixels so HiDPI viewers get the 1080p layer", () => {
    expect(ROOM_OPTIONS).toEqual({ adaptiveStream: { pixelDensity: "screen" }, dynacast: true });
  });
});
