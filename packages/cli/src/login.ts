import { createInterface } from "node:readline/promises";

// A login over SSH opens no browser the user can see, and the loopback
// callback would never reach this machine: such a session pastes the code.
export function isRemoteSession(env: NodeJS.ProcessEnv): boolean {
  return Boolean(env.SSH_CONNECTION || env.SSH_TTY);
}

export async function askForCode(): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  try {
    return await rl.question("Paste the code shown after login: ");
  } finally {
    rl.close();
  }
}
