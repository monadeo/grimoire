import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { realpathSync } from "node:fs";
import { EXIT } from "../output.js";

const BREW_CMD = ["brew", "upgrade", "monadeo/tap/grimoire"];
const NPM_ARGS = ["install", "-g", "@monadeo.com/grimoire-cli"];

export type InstallKind = "brew" | "npm";

// Windows paths come back with backslashes; compare with forward slashes.
function slashes(path: string): string {
  return path.replaceAll("\\", "/");
}

// Who installed the running binary. npm's own global folder is the npm
// install; the Homebrew formula installs with npm too, so its files also sit
// under a lib/node_modules, but inside Homebrew's Cellar and never under npm's
// global folder. A version manager (mise, Volta) or a checkout is neither.
export function installKindOf(realPath: string, npmRoot: string | undefined): InstallKind | undefined {
  const path = slashes(realPath);
  if (npmRoot && path.startsWith(slashes(npmRoot).replace(/\/?$/, "/"))) return "npm";
  if (/\/Cellar\/grimoire\//.test(path)) return "brew";
  return undefined;
}

export function detectInstallKind(binPath: string, npmRoot: string | undefined): InstallKind | undefined {
  try {
    return installKindOf(realpathSync(binPath), npmRoot === undefined ? undefined : realpathSync(npmRoot));
  } catch {
    return undefined;
  }
}

// npm is a .cmd script on Windows, which Node runs only through cmd.exe.
function runNpm(args: string[], capture: boolean): SpawnSyncReturns<string> {
  const options = { encoding: "utf8" as const, stdio: capture ? ("pipe" as const) : ("inherit" as const) };
  return process.platform === "win32"
    ? spawnSync("cmd.exe", ["/c", "npm", ...args], options)
    : spawnSync("npm", args, options);
}

function npmGlobalRoot(): string | undefined {
  const result = runNpm(["root", "-g"], true);
  const root = result.status === 0 ? result.stdout.trim() : "";
  return root || undefined;
}

// `brew upgrade` reads the LOCAL tap clone — without pulling it first, brew
// happily reports "already installed" for a version the registry has long
// superseded (observed 2026-07-18 upgrading 0.3.4→0.3.5). Pull just our tap,
// not `brew update`, which touches every tap and core. Best-effort: a pull
// failure still proceeds to upgrade with whatever the local tap knows.
function refreshTap(): void {
  const repo = spawnSync("brew", ["--repository", "monadeo/tap"], { encoding: "utf8" });
  const tapPath = repo.status === 0 ? repo.stdout.trim() : "";
  if (!tapPath) return;
  spawnSync("git", ["-C", tapPath, "pull", "--ff-only", "--quiet"], { stdio: "inherit" });
}

export function runUpdate(): number {
  const kind = detectInstallKind(process.argv[1] ?? "", npmGlobalRoot());
  if (!kind) {
    // Each command is named by its tool: npm run against a copy that mise or
    // Volta keeps installs a second, unmanaged one.
    process.stderr.write(
      "Could not tell how grimoire was installed; update it with the tool that installed it:\n" +
        `  Homebrew: ${BREW_CMD.join(" ")}\n` +
        `  npm:      npm ${NPM_ARGS.join(" ")}\n` +
        "  mise:     mise upgrade npm:@monadeo.com/grimoire-cli\n",
    );
    return EXIT.apiError;
  }
  if (kind === "brew") refreshTap();
  process.stdout.write(`${kind === "brew" ? BREW_CMD.join(" ") : ["npm", ...NPM_ARGS].join(" ")}\n`);
  const result = kind === "brew" ? spawnSync(BREW_CMD[0], BREW_CMD.slice(1), { stdio: "inherit" }) : runNpm(NPM_ARGS, false);
  if (result.error) {
    process.stderr.write(`update failed: ${result.error.message}\n`);
    return EXIT.apiError;
  }
  return result.status === 0 ? EXIT.ok : EXIT.apiError;
}
