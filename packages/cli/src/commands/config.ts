import {
  DEFAULT_API_BASE,
  globalConfigPath,
  loadGlobalConfig,
  updateGlobalConfigFile,
  storeMachineToken,
  readMachineToken,
  clearMachineToken,
  type GlobalConfig,
} from "@monadeo.com/grimoire-core";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { UsageError, type ParsedArgs } from "../args.js";
import { EXIT } from "../output.js";

interface KeySpec {
  prop: keyof GlobalConfig;
  describe: string;
  parse(raw: string): GlobalConfig[keyof GlobalConfig];
}

function intInRange(name: string, raw: string, min: number): number {
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min) {
    throw new UsageError(`${name} must be an integer >= ${min}`);
  }
  return value;
}

export const CONFIG_KEYS: Record<string, KeySpec> = {
  "api-url": {
    prop: "apiBaseUrl",
    describe: `API origin without a path (default ${DEFAULT_API_BASE}; env GRIMOIRE_API_URL overrides)`,
    parse: (raw) => {
      if (!/^https?:\/\/[^/]+$/.test(raw)) {
        throw new UsageError("api-url must be a bare origin, e.g. https://api.example.com");
      }
      return raw;
    },
  },
  "update-check-hours": {
    prop: "updateCheckHours",
    describe: "hours between CLI update checks (default 24, 0 disables)",
    parse: (raw) => intInRange("update-check-hours", raw, 0),
  },
  "skill-links": {
    prop: "skillLinks",
    describe: "off stops the offer to link the skill into agents; `grimoire update skill` still does it",
    parse: (raw) => {
      if (raw !== "on" && raw !== "off") throw new UsageError("skill-links must be on or off");
      return raw;
    },
  },
  reranker: {
    prop: "reranker",
    describe: "reranker for every search, one of `grimoire whoami`; unset means the server default",
    parse: (raw) => {
      if (raw !== "local" && !raw.startsWith("openrouter/")) {
        throw new UsageError("reranker must be `local` or an `openrouter/...` name from `grimoire whoami`");
      }
      return raw;
    },
  },
};

// auth-token is a secret and lives in a 0600 file, not the world-readable
// config.json — so it is handled outside the CONFIG_KEYS (GlobalConfig) framework.
const AUTH_TOKEN_KEY = "auth-token";
const MACHINE_TOKEN_RE = /^mt_[A-Za-z0-9_-]{32,}$/;
const USAGE =
  "Usage: grimoire config [<key>] [<value>] [--unset]  (keys: " +
  [...Object.keys(CONFIG_KEYS), AUTH_TOKEN_KEY].join(", ") +
  ")";

// A token typed on the command line stays in the shell history. In a
// terminal the CLI asks for it without echoing; --stdin reads it from a pipe.
async function askHidden(question: string): Promise<string | undefined> {
  process.stderr.write(question);
  const discard = new Writable({ write: (_chunk, _encoding, done) => done() });
  const rl = createInterface({ input: process.stdin, output: discard, terminal: true });
  const cancel = new AbortController();
  rl.on("SIGINT", () => cancel.abort());
  try {
    return await rl.question("", { signal: cancel.signal });
  } catch {
    return undefined;
  } finally {
    rl.close();
    process.stderr.write("\n");
  }
}

async function readStdin(): Promise<string> {
  process.stdin.setEncoding("utf8");
  let text = "";
  for await (const chunk of process.stdin) text += chunk;
  return text;
}

export async function runConfig(args: ParsedArgs): Promise<number> {
  const [key, value] = args.positionals;
  if (key === undefined) {
    const resolved = loadGlobalConfig();
    process.stdout.write(`config file: ${globalConfigPath()}\n`);
    for (const [name, spec] of Object.entries(CONFIG_KEYS)) {
      const current = resolved[spec.prop];
      process.stdout.write(`${name} = ${current === undefined ? "(unset)" : JSON.stringify(current)}  # ${spec.describe}\n`);
    }
    process.stdout.write(
      `${AUTH_TOKEN_KEY} = ${readMachineToken() ? "(set)" : "(unset)"}  # machine token, stored 0600 (env GRIMOIRE_AUTH_TOKEN overrides)\n`,
    );
    return EXIT.ok;
  }
  if (key === AUTH_TOKEN_KEY) {
    if (args.bools.has("unset")) {
      clearMachineToken();
      process.stdout.write(`${AUTH_TOKEN_KEY} unset\n`);
      return EXIT.ok;
    }
    let token: string | undefined = value;
    if (args.bools.has("stdin")) {
      token = await readStdin();
    } else if (value === undefined) {
      if (!process.stdin.isTTY) {
        // Never echo the secret — report presence only.
        process.stdout.write(`${readMachineToken() ? "(set)" : "(unset)"}\n`);
        return EXIT.ok;
      }
      token = await askHidden("Paste the machine token (it is not shown): ");
      if (token === undefined) {
        process.stderr.write("left as is\n");
        return EXIT.ok;
      }
    }
    token = (token ?? "").trim();
    if (!MACHINE_TOKEN_RE.test(token)) {
      throw new UsageError("auth-token must be a machine token starting with mt_");
    }
    storeMachineToken(token);
    process.stdout.write(`${AUTH_TOKEN_KEY} set\n`);
    return EXIT.ok;
  }
  const spec = CONFIG_KEYS[key];
  if (!spec) throw new UsageError(USAGE);
  if (args.bools.has("unset")) {
    updateGlobalConfigFile({ [spec.prop]: undefined });
    process.stdout.write(`${key} unset\n`);
    return EXIT.ok;
  }
  if (value === undefined) {
    const current = loadGlobalConfig()[spec.prop];
    process.stdout.write(`${current === undefined ? "" : JSON.stringify(current)}\n`);
    return EXIT.ok;
  }
  updateGlobalConfigFile({ [spec.prop]: spec.parse(value) });
  process.stdout.write(`${key} = ${value}\n`);
  return EXIT.ok;
}
