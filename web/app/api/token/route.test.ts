import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signMeeting } from "@/lib/meeting-link";

const sdk = vi.hoisted(() => ({
  listDispatch: vi.fn(),
  createDispatch: vi.fn(),
  tokenOptions: [] as Array<{ identity: string; name: string }>,
}));

vi.mock("livekit-server-sdk", () => ({
  AgentDispatchClient: class {
    listDispatch = sdk.listDispatch;
    createDispatch = sdk.createDispatch;
  },
  AccessToken: class {
    roomConfig: unknown;
    constructor(_key: string, _secret: string, options: { identity: string; name: string }) {
      sdk.tokenOptions.push(options);
    }
    addGrant() {}
    async toJwt() {
      return "jwt-token";
    }
  },
  RoomConfiguration: class {
    constructor(public init: unknown) {}
  },
  RoomAgentDispatch: class {
    constructor(public init: unknown) {}
  },
}));

const { POST } = await import("./route");

const secret = "s".repeat(32);
const nowMs = 1_800_000_000_000;
const nowSeconds = nowMs / 1000;
const room = "m-abcdefghijklmnop";

function link(overrides: Record<string, unknown> = {}) {
  const exp = nowSeconds + 3600;
  return {
    identity: "alice",
    language: "bn",
    room,
    pair: "bn-en",
    exp,
    sig: signMeeting(room, "bn-en", exp, secret),
    ...overrides,
  };
}

function request(body: unknown): Request {
  return new Request("http://x.test/api/token", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.stubEnv("LIVEKIT_API_KEY", "key");
  vi.stubEnv("LIVEKIT_API_SECRET", "livekit-secret");
  vi.stubEnv("LIVEKIT_URL", "wss://example.livekit.cloud");
  vi.stubEnv("STAFF_PASSCODE", "p".repeat(16));
  vi.stubEnv("MEETING_LINK_SECRET", secret);
  vi.useFakeTimers();
  vi.setSystemTime(nowMs);
  sdk.listDispatch.mockReset().mockResolvedValue([]);
  sdk.createDispatch.mockReset().mockResolvedValue({});
  sdk.tokenOptions.length = 0;
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function errorOf(res: Response): Promise<string> {
  return ((await res.json()) as { error: string }).error;
}

describe("POST /api/token", () => {
  it("issues a token for a valid signed link", async () => {
    const res = await POST(request(link()));
    expect(res.status).toBe(200);
    expect((await res.json()).token).toBe("jwt-token");
    expect(sdk.listDispatch).toHaveBeenCalledWith(room);
  });

  it("rejects a missing signature without calling LiveKit", async () => {
    const res = await POST(request(link({ sig: undefined })));
    expect(res.status).toBe(403);
    expect(await errorOf(res)).toBe("This meeting link is invalid");
    expect(sdk.listDispatch).not.toHaveBeenCalled();
  });

  it("rejects a tampered room without calling LiveKit", async () => {
    const res = await POST(request(link({ room: "m-someotherroom1" })));
    expect(res.status).toBe(403);
    expect(await errorOf(res)).toBe("This meeting link is invalid");
    expect(sdk.listDispatch).not.toHaveBeenCalled();
  });

  it("rejects an expired link without calling LiveKit", async () => {
    const exp = nowSeconds - 1;
    const res = await POST(request(link({ exp, sig: signMeeting(room, "bn-en", exp, secret) })));
    expect(res.status).toBe(403);
    expect(await errorOf(res)).toBe("This meeting link has expired");
    expect(sdk.listDispatch).not.toHaveBeenCalled();
  });

  it("accepts exp as a numeric string", async () => {
    const res = await POST(request(link({ exp: String(nowSeconds + 3600) })));
    expect(res.status).toBe(200);
  });

  it.each(["abc", "1.5", "1e12", ""])("rejects exp %j as invalid, not 500", async (exp) => {
    const res = await POST(request(link({ exp })));
    expect(res.status).toBe(403);
    expect(await errorOf(res)).toBe("This meeting link is invalid");
  });

  it("still rejects a language outside the pair", async () => {
    expect((await POST(request(link({ language: "ja" })))).status).toBe(400);
  });

  it("still rejects a conflicting pair on an existing dispatch", async () => {
    sdk.listDispatch.mockResolvedValue([
      { agentName: "meeting-interpreter", metadata: JSON.stringify({ pair: "bn-ja" }) },
    ]);
    expect((await POST(request(link()))).status).toBe(409);
  });

  it.each(["Rahim Uddin", "রহিম", "山田 太郎"])(
    "accepts the display name %j and derives a safe identity",
    async (name) => {
      const res = await POST(request(link({ identity: name })));
      expect(res.status).toBe(200);
      const options = sdk.tokenOptions[0];
      expect(options.name).toBe(name);
      expect(options.identity).toMatch(/^[A-Za-z0-9._@-]{1,128}$/);
    },
  );

  it("gives two people with the same name different identities", async () => {
    await POST(request(link({ identity: "Alice" })));
    await POST(request(link({ identity: "Alice" })));
    expect(sdk.tokenOptions[0].identity).not.toBe(sdk.tokenOptions[1].identity);
  });

  it("rejects an empty or over-long name", async () => {
    expect((await POST(request(link({ identity: "   " })))).status).toBe(400);
    expect((await POST(request(link({ identity: "x".repeat(65) })))).status).toBe(400);
  });
});
