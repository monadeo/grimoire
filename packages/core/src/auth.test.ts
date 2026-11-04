import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { get as httpGet } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { browserLogin, configDir, fetchAuthConfig, gotrueToken, pasteLogin, readSession } from "./auth.js";
import { ApiError } from "./errors.js";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "grimauth-"));
  process.env.XDG_CONFIG_HOME = dir;
});

afterEach(() => {
  delete process.env.XDG_CONFIG_HOME;
  rmSync(dir, { recursive: true, force: true });
  vi.unstubAllGlobals();
});

describe("configDir", () => {
  it("falls back to ~/.config when XDG_CONFIG_HOME is empty or relative, never the working folder", () => {
    const home = process.env.HOME;
    process.env.HOME = dir;
    try {
      expect(configDir()).toBe(join(dir, "grimoire"));
      for (const unusable of ["", "relative/config"]) {
        process.env.XDG_CONFIG_HOME = unusable;
        expect(configDir()).toBe(join(dir, ".config", "grimoire"));
      }
    } finally {
      process.env.HOME = home;
    }
  });
});

const CONFIG = {
  supabase_url: "https://sb.test",
  supabase_anon_key: "anon",
  oauth_provider: "custom:zitadel",
  redirect_urls: ["http://127.0.0.1:53682/callback", "http://127.0.0.1:53683/callback"],
};

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function hit(url: string): Promise<number> {
  return new Promise((resolve, reject) => {
    httpGet(url, { agent: false }, (res) => {
      res.resume();
      res.on("end", () => resolve(res.statusCode ?? 0));
    }).on("error", reject);
  });
}

describe("fetchAuthConfig", () => {
  it("reads the public login parameters from the API", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL | Request) => {
        expect(String(url)).toBe("https://api.test/v1/auth/config");
        return jsonResponse(200, CONFIG);
      }),
    );
    expect(await fetchAuthConfig("https://api.test/")).toEqual(CONFIG);
  });

  it("rejects a payload without callbacks", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(200, { ...CONFIG, redirect_urls: [] })));
    await expect(fetchAuthConfig("https://api.test")).rejects.toBeInstanceOf(ApiError);
  });
});

describe("gotrueToken", () => {
  it("maps a rejected refresh to refresh_failed", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(400, { error: "invalid_grant" })));
    const err = await gotrueToken("https://sb.test", "anon", "refresh_token", { refresh_token: "x" }).catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).code).toBe("refresh_failed");
  });
});

describe("browserLogin (PKCE)", () => {
  it("opens the authorize URL, receives the code on loopback, exchanges it, stores the session", async () => {
    const exchanges: Record<string, string>[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
        const target = String(url);
        if (target.endsWith("/v1/auth/config")) return jsonResponse(200, CONFIG);
        expect(target).toBe("https://sb.test/auth/v1/token?grant_type=pkce");
        expect((init?.headers as Record<string, string>).apikey).toBe("anon");
        exchanges.push(JSON.parse(String(init?.body)) as Record<string, string>);
        return jsonResponse(200, { access_token: "at", refresh_token: "rt", expires_in: 3600 });
      }),
    );

    let authorizeUrl = "";
    const openBrowser = (url: string): void => {
      authorizeUrl = url;
      const parsed = new URL(url);
      const callback = parsed.searchParams.get("redirect_to") ?? "";
      void hit(`${callback}?code=the-code`);
    };

    await browserLogin("https://api.test", openBrowser, 10_000);

    const parsed = new URL(authorizeUrl);
    expect(parsed.origin + parsed.pathname).toBe("https://sb.test/auth/v1/authorize");
    expect(parsed.searchParams.get("provider")).toBe("custom:zitadel");
    expect(parsed.searchParams.get("code_challenge_method")).toBe("s256");
    const redirectTo = parsed.searchParams.get("redirect_to") ?? "";
    const base = redirectTo.slice(0, redirectTo.lastIndexOf("/"));
    expect(CONFIG.redirect_urls).toContain(base);
    expect(redirectTo.slice(base.length + 1)).toMatch(/^[A-Za-z0-9_-]{16,}$/);

    expect(exchanges).toHaveLength(1);
    const { auth_code, code_verifier } = exchanges[0];
    expect(auth_code).toBe("the-code");
    const expectedChallenge = createHash("sha256").update(code_verifier).digest("base64url");
    expect(parsed.searchParams.get("code_challenge")).toBe(expectedChallenge);

    expect(readSession()).toEqual({ refresh_token: "rt", supabase_url: "https://sb.test", supabase_anon_key: "anon" });
    expect(statSync(join(dir, "grimoire", "credentials.json")).mode & 0o777).toBe(0o600);
  });

  it("fails when the provider returns an error on the callback", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(200, CONFIG)));
    const openBrowser = (url: string): void => {
      const callback = new URL(url).searchParams.get("redirect_to") ?? "";
      void hit(`${callback}?error=access_denied&error_description=denied`);
    };
    await expect(browserLogin("https://api.test", openBrowser, 10_000)).rejects.toThrow(/denied/);
    expect(readSession()).toBeUndefined();
  });
});

describe("pasteLogin (a terminal whose browser runs elsewhere)", () => {
  it("sends the browser to the API's code page and exchanges the pasted code with its own verifier", async () => {
    const exchanges: Record<string, string>[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
        if (String(url).endsWith("/v1/auth/config")) return jsonResponse(200, CONFIG);
        exchanges.push(JSON.parse(String(init?.body)) as Record<string, string>);
        return jsonResponse(200, { access_token: "at", refresh_token: "rt", expires_in: 3600 });
      }),
    );
    let shown = "";
    await pasteLogin(
      "https://api.test/",
      (url) => {
        shown = url;
      },
      async () => "  pasted-code \n",
    );

    const parsed = new URL(shown);
    expect(parsed.searchParams.get("redirect_to")).toBe("https://api.test/v1/auth/code");
    expect(exchanges).toHaveLength(1);
    expect(exchanges[0].auth_code).toBe("pasted-code");
    const challenge = createHash("sha256").update(exchanges[0].code_verifier).digest("base64url");
    expect(parsed.searchParams.get("code_challenge")).toBe(challenge);
    expect(readSession()).toEqual({ refresh_token: "rt", supabase_url: "https://sb.test", supabase_anon_key: "anon" });
  });

  it("refuses an empty paste without calling the token endpoint", async () => {
    const calls = vi.fn(async () => jsonResponse(200, CONFIG));
    vi.stubGlobal("fetch", calls);
    await expect(pasteLogin("https://api.test", () => undefined, async () => "   ")).rejects.toThrow(/no code/);
    expect(calls).toHaveBeenCalledTimes(1);
    expect(readSession()).toBeUndefined();
  });
});

describe("browserLogin state binding", () => {
  it("ignores a callback whose state segment does not match", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(200, CONFIG)));
    let attempts = 0;
    const openBrowser = (url: string): void => {
      const redirectTo = new URL(url).searchParams.get("redirect_to") ?? "";
      const base = redirectTo.slice(0, redirectTo.lastIndexOf("/"));
      void hit(`${base}/wrong-state?code=stolen`).then((status) => {
        attempts = status;
        void hit(`${redirectTo}?error=access_denied&error_description=stop`);
      });
    };
    await expect(browserLogin("https://api.test", openBrowser, 10_000)).rejects.toThrow(/stop/);
    expect(attempts).toBe(404);
    expect(readSession()).toBeUndefined();
  });
});
