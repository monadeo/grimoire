import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { detectInstallKind, installKindOf } from "./update.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs.length = 0;
});

function tempBin(realDir: string): { real: string; link: string } {
  const root = mkdtempSync(join(tmpdir(), "grimupd-"));
  dirs.push(root);
  const real = join(root, realDir, "grimoire.js");
  mkdirSync(join(root, realDir).replace(/\/grimoire\.js$/, ""), { recursive: true });
  mkdirSync(join(real, ".."), { recursive: true });
  writeFileSync(real, "");
  const link = join(root, "bin-grimoire");
  symlinkSync(real, link);
  return { real, link };
}

// npm's global folder, created so realpath can resolve it.
function npmRootOf(relative: string): string {
  const root = mkdtempSync(join(tmpdir(), "grimnpm-"));
  dirs.push(root);
  mkdirSync(join(root, relative), { recursive: true });
  return join(root, relative);
}

function tempBinWithRoot(rootDir: string, inside: string): { link: string; root: string } {
  const base = mkdtempSync(join(tmpdir(), "grimupd-"));
  dirs.push(base);
  const root = join(base, rootDir);
  const real = join(root, inside, "grimoire.js");
  mkdirSync(join(real, ".."), { recursive: true });
  writeFileSync(real, "");
  const link = join(base, "bin-grimoire");
  symlinkSync(real, link);
  return { link, root };
}

describe("detectInstallKind", () => {
  it("detects a Homebrew install, whose formula also installs with npm", () => {
    const { link } = tempBin("homebrew/Cellar/grimoire/0.3.3/libexec/lib/node_modules/@monadeo.com/grimoire-cli/dist");
    expect(detectInstallKind(link, npmRootOf("homebrew/lib/node_modules"))).toBe("brew");
  });

  it("detects a global npm install from npm's own global folder, Homebrew's Node included", () => {
    const { link, root } = tempBinWithRoot("homebrew/lib/node_modules", "@monadeo.com/grimoire-cli/dist");
    expect(detectInstallKind(link, root)).toBe("npm");
  });

  it("refuses to guess for a version manager's copy, a checkout and missing paths", () => {
    const mise = tempBin("mise/installs/npm-monadeo-com-grimoire-cli/0.19.16/lib/node_modules/@monadeo.com/grimoire-cli/dist");
    expect(detectInstallKind(mise.link, npmRootOf("mise/installs/node/22/lib/node_modules"))).toBeUndefined();
    const { link } = tempBin("some/checkout/packages/cli/dist");
    expect(detectInstallKind(link, undefined)).toBeUndefined();
    expect(detectInstallKind("/nonexistent/grimoire", undefined)).toBeUndefined();
  });
});

describe("installKindOf", () => {
  it("reads Windows paths", () => {
    const npmRoot = "C:\\Users\\ada\\AppData\\Roaming\\npm\\node_modules";
    expect(installKindOf(`${npmRoot}\\@monadeo.com\\grimoire-cli\\dist\\index.js`, npmRoot)).toBe("npm");
    expect(installKindOf("C:\\tools\\grimoire\\index.js", npmRoot)).toBeUndefined();
  });
});
