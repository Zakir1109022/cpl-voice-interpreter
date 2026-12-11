import { afterEach, describe, expect, it, vi } from "vitest";
import { createMeeting } from "./create-meeting";

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("createMeeting", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("posts the passcode and pair as JSON", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse(200, { url: "/m/r", exp: 1 }));

    await createMeeting({ passcode: "p", pair: "bn-ja" }, fetchImpl);

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl).toHaveBeenCalledWith("/api/meetings", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ passcode: "p", pair: "bn-ja" }),
    });
  });

  it("returns the meeting on success", async () => {
    const url = "/m/r?pair=bn-en&exp=1&sig=s";
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse(200, { url, exp: 1 }));

    const result = await createMeeting({ passcode: "p", pair: "bn-en" }, fetchImpl);

    expect(result).toEqual({ ok: true, meeting: { url, exp: 1 } });
  });

  it("returns the API error message", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(jsonResponse(401, { error: "Incorrect staff passcode" }));

    const result = await createMeeting({ passcode: "wrong", pair: "bn-en" }, fetchImpl);

    expect(result).toEqual({ ok: false, error: "Incorrect staff passcode" });
  });

  it("falls back when the error body is not JSON", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response("<html>", { status: 502 }));

    const result = await createMeeting({ passcode: "p", pair: "bn-en" }, fetchImpl);

    expect(result).toEqual({ ok: false, error: "Could not create the meeting (502)" });
  });

  it("rejects a success response without a url", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse(200, { exp: 1 }));

    const result = await createMeeting({ passcode: "p", pair: "bn-en" }, fetchImpl);

    expect(result).toEqual({ ok: false, error: "Could not create the meeting" });
  });

  it("treats a JSON null body as an error instead of throwing", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse(500, null));

    const result = await createMeeting({ passcode: "p", pair: "bn-en" }, fetchImpl);

    expect(result).toEqual({ ok: false, error: "Could not create the meeting (500)" });
  });

  it("reports a network failure", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const fetchImpl = vi.fn<typeof fetch>().mockRejectedValue(new TypeError("Failed to fetch"));

    const result = await createMeeting({ passcode: "p", pair: "bn-en" }, fetchImpl);

    expect(result).toEqual({ ok: false, error: "Could not create the meeting" });
  });
});
