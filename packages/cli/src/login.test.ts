import { describe, expect, it } from "vitest";
import { isRemoteSession } from "./login.js";

describe("isRemoteSession", () => {
  it("is true over SSH, whichever variable the session sets", () => {
    expect(isRemoteSession({ SSH_CONNECTION: "10.0.0.2 52100 10.0.0.9 22" })).toBe(true);
    expect(isRemoteSession({ SSH_TTY: "/dev/ttys003" })).toBe(true);
  });

  it("is false on a local terminal", () => {
    expect(isRemoteSession({ TERM: "xterm-256color" })).toBe(false);
  });
});
