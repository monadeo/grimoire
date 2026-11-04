import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readMachineToken } from "@monadeo.com/grimoire-core";
import { parseArgs, UsageError } from "../args.js";
import { runConfig } from "./config.js";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "grimcfgcmd-"));
  process.env.XDG_CONFIG_HOME = dir;
});

afterEach(() => {
  delete process.env.XDG_CONFIG_HOME;
  rmSync(dir, { recursive: true, force: true });
});

// Argument errors throw before runConfig starts; an async wrapper turns both
// kinds into a rejection.
async function configure(argv: string[]): Promise<number> {
  return runConfig(parseArgs(argv));
}

function file(): Record<string, unknown> {
  return JSON.parse(readFileSync(join(dir, "grimoire", "config.json"), "utf8")) as Record<string, unknown>;
}

describe("grimoire config", () => {
  it("sets, gets, and unsets a key", async () => {
    const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    try {
      await runConfig(parseArgs(["update-check-hours", "12"]));
      expect(file().updateCheckHours).toBe(12);
      await runConfig(parseArgs(["update-check-hours"]));
      expect(stdout).toHaveBeenLastCalledWith("12\n");
      await runConfig(parseArgs(["update-check-hours", "--unset"]));
      expect(file().updateCheckHours).toBeUndefined();
    } finally {
      stdout.mockRestore();
    }
  });

  it("lists all keys with the config path", async () => {
    const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    try {
      await runConfig(parseArgs([]));
      const out = stdout.mock.calls.map((c) => c[0]).join("");
      expect(out).toContain("config file:");
      expect(out).toContain("update-check-hours");
      expect(out).toContain("api-url");
    } finally {
      stdout.mockRestore();
    }
  });

  it("rejects unknown keys and invalid values", async () => {
    await expect(configure(["nope", "1"])).rejects.toThrow(UsageError);
    await expect(configure(["update-check-hours", "-1"])).rejects.toThrow(UsageError);
    await expect(configure(["api-url", "https://host/with-path"])).rejects.toThrow(UsageError);
  });

  it("never bakes the env override into the file", async () => {
    process.env.GRIMOIRE_API_URL = "https://env-only.example";
    const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    try {
      await runConfig(parseArgs(["update-check-hours", "48"]));
      expect(file().apiBaseUrl).toBeUndefined();
    } finally {
      stdout.mockRestore();
      delete process.env.GRIMOIRE_API_URL;
    }
  });

  it("stores the machine token in a private file, never in config.json", async () => {
    const token = "mt_" + "a".repeat(64);
    const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    try {
      await runConfig(parseArgs(["auth-token", token]));
      expect(readMachineToken()).toBe(token);
      // Bearer secret must not land in the world-readable config.json.
      expect(existsSync(join(dir, "grimoire", "config.json"))).toBe(false);
      // No group/other permission bits (0600), independent of the test umask.
      expect(statSync(join(dir, "grimoire", "machine-token")).mode & 0o077).toBe(0);
      await runConfig(parseArgs(["auth-token"]));
      expect(stdout).toHaveBeenLastCalledWith("(set)\n");
      await runConfig(parseArgs(["auth-token", "--unset"]));
      expect(readMachineToken()).toBeUndefined();
    } finally {
      stdout.mockRestore();
    }
  });

  it("reads the machine token from stdin with --stdin, so it stays out of the shell history", async () => {
    const token = "mt_" + "b".repeat(64);
    const stdin = Object.getOwnPropertyDescriptor(process, "stdin");
    Object.defineProperty(process, "stdin", { value: Readable.from([`${token}\n`]), configurable: true });
    const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    try {
      await runConfig(parseArgs(["auth-token", "--stdin"]));
      expect(readMachineToken()).toBe(token);
    } finally {
      stdout.mockRestore();
      if (stdin) Object.defineProperty(process, "stdin", stdin);
    }
  });

  it("rejects a malformed machine token", async () => {
    await expect(configure(["auth-token", "not-a-token"])).rejects.toThrow(UsageError);
  });

  it("lists auth-token presence without echoing the secret", async () => {
    const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    try {
      await runConfig(parseArgs([]));
      const out = stdout.mock.calls.map((c) => c[0]).join("");
      expect(out).toContain("auth-token = (unset)");
    } finally {
      stdout.mockRestore();
    }
  });
});
