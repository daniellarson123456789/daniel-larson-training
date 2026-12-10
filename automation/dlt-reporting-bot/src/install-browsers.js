import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Refresh package indexes, then let Playwright install Chromium and its OS
// packages. Both steps are retried. apt-get update can succeed after touching
// only a third-party repository, and the following install then cannot locate
// font packages. The workflow also pins ubuntu-24.04: Ubuntu 26.04 no longer
// ships the font packages Playwright 1.63 requests, so a retry cannot succeed
// on that image.
export const BROWSER_INSTALL_ATTEMPTS = 4;

export const BROWSER_INSTALL_COMMANDS = Object.freeze([
  Object.freeze(["sudo", "apt-get", "update", "-y", "-o", "Acquire::Retries=3"]),
  Object.freeze(["npx", "playwright", "install", "--with-deps", "chromium"])
]);

export function commandFailure(command, args, code, signal) {
  const how = signal ? `signal ${signal}` : `exit ${code}`;
  const error = new Error(`${command} ${args.join(" ")} failed (${how}).`);
  error.code = "BROWSER_INSTALL_FAILED";
  error.exitCode = code ?? null;
  return error;
}

export function runCommand(command, args, { spawnImpl = spawn, env = process.env } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawnImpl(command, args, { stdio: "inherit", env });
    child.on("error", reject);
    child.on("exit", (code, signal) => {
      if (code === 0 && !signal) resolve();
      else reject(commandFailure(command, args, code, signal));
    });
  });
}

export async function installBrowsers({
  attempts = BROWSER_INSTALL_ATTEMPTS,
  run = runCommand,
  wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  log = console.warn
} = {}) {
  if (!Number.isInteger(attempts) || attempts < 1) throw new Error("Browser install attempt count is invalid.");
  let lastError;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      for (const [command, ...args] of BROWSER_INSTALL_COMMANDS) await run(command, args);
      return;
    } catch (error) {
      lastError = error;
      if (attempt === attempts - 1) break;
      const delay = 1000 * (2 ** attempt);
      log(`Browser install failed; retry ${attempt + 1}/${attempts - 1} in ${delay}ms.`);
      await wait(delay);
    }
  }
  throw lastError ?? new Error("Browser install failed.");
}

const invokedDirectly = process.argv[1]
  && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedDirectly) {
  installBrowsers().catch((error) => {
    console.error(error instanceof Error ? error.message : "Browser install failed.");
    process.exitCode = 1;
  });
}
