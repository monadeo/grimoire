import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readSession, storeSession } from "./auth.js";
import { GrimoireClient } from "./client.js";

const API = "https://api.test";
const SESSION = { refresh_token: "rt-1", supabase_url: "https://sb.test", supabase_anon_key: "anon" };

let dir: string;
let refreshes: number;
let bearers: string[];

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

// GoTrue hands out access token at-N and refresh token rt-N for the Nth
// refresh; the API refuses only the tokens listed in `refused`.
function stubServers(refused: string[] = []): void {
  vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
    if (url.startsWith("https://sb.test/auth/v1/token")) {
      refreshes += 1;
      return Promise.resolve(
        jsonResponse(200, {
          access_token: `at-${refreshes}`,
          refresh_token: `rt-${refreshes + 1}`,
          expires_in: 3600,
        }),
      );
    }
    const bearer = String((init.headers as Record<string, string>).Authorization).replace("Bearer ", "");
    bearers.push(bearer);
    return Promise.resolve(refused.includes(bearer) ? jsonResponse(401, { detail: "no" }) : jsonResponse(200, []));
  });
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "grimclient-"));
  process.env.XDG_CONFIG_HOME = dir;
  delete process.env.GRIMOIRE_AUTH_TOKEN;
  refreshes = 0;
  bearers = [];
});

afterEach(() => {
  delete process.env.XDG_CONFIG_HOME;
  rmSync(dir, { recursive: true, force: true });
  vi.unstubAllGlobals();
});

describe("GrimoireClient session tokens", () => {
  it("stores the access token it refreshed, so the next process does not refresh again", async () => {
    storeSession(SESSION);
    stubServers();
    await new GrimoireClient({ baseUrl: API }).listSources();
    await new GrimoireClient({ baseUrl: API }).listSources();

    expect(refreshes).toBe(1);
    expect(bearers).toEqual(["at-1", "at-1"]);
    expect(readSession()?.refresh_token).toBe("rt-2");
    expect(readSession()?.access_token).toBe("at-1");
  });

  it("refreshes when the stored access token is about to expire", async () => {
    storeSession({ ...SESSION, access_token: "old", access_expires_at: Date.now() + 30_000 });
    stubServers();
    await new GrimoireClient({ baseUrl: API }).listSources();

    expect(refreshes).toBe(1);
    expect(bearers).toEqual(["at-1"]);
  });

  it("never reuses a stored access token the API refused", async () => {
    storeSession({ ...SESSION, access_token: "revoked", access_expires_at: Date.now() + 3_600_000 });
    stubServers(["revoked"]);
    await new GrimoireClient({ baseUrl: API }).listSources();

    expect(refreshes).toBe(1);
    expect(bearers).toEqual(["revoked", "at-1"]);
    expect(readSession()?.access_token).toBe("at-1");
  });
});
