import { describe, expect, it } from "vitest";
import { ApiError } from "@monadeo.com/grimoire-core";
import { describeError, describeToken, reissueTarget, tokenSetup } from "./output.js";

describe("describeError", () => {
  it("names the status and the proxy's reason instead of printing its HTML page", () => {
    const page =
      '<!DOCTYPE html><html><head><title>Error</title></head><body><script>window.POMERIUM_DATA = {"page":"Error","status":"503","statusText":"upstream_reset_before_response_started{delayed_connect_error:_Connection_refused}"};</script></body></html>';
    expect(describeError(new ApiError(503, "error", page))).toBe(
      "error: the API is unreachable — the proxy answered HTTP 503 (upstream_reset_before_response_started{delayed_connect_error:_Connection_refused})",
    );
  });

  it("keeps the API's own error text", () => {
    expect(describeError(new ApiError(401, "unauthorized", "unknown or revoked machine token"))).toBe(
      "error: unauthorized — unknown or revoked machine token",
    );
    expect(describeError(new ApiError(404, "not_found", { detail: "job not found" }))).toBe(
      'error: not_found — {"detail":"job not found"}',
    );
  });
});

describe("machine tokens", () => {
  const token = {
    id: "7f1e0000-0000-4000-8000-000000000001",
    name: "jane-laptop",
    quota_per_day: 2000,
    is_staff: false,
    created_at: "2026-10-26T09:00:00Z",
    revoked_at: null,
  };

  it("lists a token under the subject staff grants and revokes it by", () => {
    expect(describeToken(token)).toBe("mt:7f1e0000-0000-4000-8000-000000000001  active  token  jane-laptop  2000/day  2026-10-26");
    expect(describeToken({ ...token, revoked_at: "2026-10-27T09:00:00Z" })).toContain("  revoked  ");
  });

  it("reissues only one live, non-staff token", () => {
    const revoked = { ...token, id: "old", revoked_at: "2026-10-01T00:00:00Z" };
    expect(reissueTarget([revoked, token], "jane-laptop")).toBe(token);
    expect(reissueTarget([revoked], "jane-laptop")).toBe("no live token named jane-laptop");
    expect(reissueTarget([token, { ...token, id: "twin" }], "jane-laptop")).toMatch(/^2 live tokens named jane-laptop/);
    expect(reissueTarget([{ ...token, is_staff: true }], "jane-laptop")).toMatch(/staff token/);
  });

  it("gives the holder every command between install and a working search", () => {
    const setup = tokenSetup();
    expect(setup).toContain("npm install -g @monadeo.com/grimoire-cli");
    // Pasted at a hidden prompt, never typed into the shell history.
    expect(setup).toContain("grimoire config auth-token ");
    expect(setup).not.toContain("mt_");
    expect(setup).toContain("grimoire setup claude-code");
  });
});
