import test from "node:test";
import assert from "node:assert/strict";
import { BROWSER_INSTALL_COMMANDS, installBrowsers } from "../src/install-browsers.js";

const quiet = { log: () => {}, wait: async () => {} };

test("installs browsers only after apt-get update, using the fixed commands", async () => {
  const commands = [];
  await installBrowsers({
    ...quiet,
    wait: async () => { throw new Error("a clean install must not retry"); },
    run: async (command, args) => { commands.push([command, ...args]); }
  });
  assert.deepEqual(commands, BROWSER_INSTALL_COMMANDS.map((command) => [...command]));
  assert.deepEqual(commands[0].slice(0, 3), ["sudo", "apt-get", "update"]);
  assert.deepEqual(commands[1], ["npx", "playwright", "install", "--with-deps", "chromium"]);
});

test("retries apt and browser install failures with backoff, then succeeds", async () => {
  const commands = [];
  const delays = [];
  const logs = [];
  let aptFailures = 1;
  let browserFailures = 1;
  await installBrowsers({
    log: (line) => logs.push(line),
    wait: async (ms) => { delays.push(ms); },
    run: async (command, args) => {
      commands.push(command);
      if (command === "sudo" && aptFailures > 0) {
        aptFailures -= 1;
        throw new Error("apt-get update failed");
      }
      if (command === "npx" && browserFailures > 0) {
        browserFailures -= 1;
        const error = new Error("npx playwright install --with-deps chromium failed (exit 100).");
        error.exitCode = 100;
        throw error;
      }
      assert.deepEqual([command, ...args], [...BROWSER_INSTALL_COMMANDS[command === "sudo" ? 0 : 1]]);
    }
  });
  assert.deepEqual(commands, ["sudo", "sudo", "npx", "sudo", "npx"]);
  assert.deepEqual(delays, [1000, 2000]);
  assert.equal(logs.some((line) => /secret|student|Bearer/i.test(line)), false);
});

test("gives up after four attempts and does not continue once a command fails", async () => {
  let calls = 0;
  const logs = [];
  await assert.rejects(installBrowsers({
    log: (line) => logs.push(line),
    wait: async () => {},
    run: async () => {
      calls += 1;
      throw new Error("still failing");
    }
  }), /still failing/);
  assert.equal(calls, 4);
  assert.equal(logs.length, 3);
  assert.match(logs[0], /retry 1\/3 in 1000ms/);
  assert.equal(logs.some((line) => line.includes("still failing")), false);
});
