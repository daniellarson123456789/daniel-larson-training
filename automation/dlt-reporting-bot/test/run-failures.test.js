import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { loadLedger, saveLedger } from "../src/ledger.js";
import {
  ALERT_AFTER_CONSECUTIVE_FAILURES,
  UNREADABLE_MESSAGE,
  loadFailureState,
  outcomeRequestFromEnv,
  recordRunOutcome,
  reportingStepsSucceeded
} from "../src/run-failures.js";

const silent = { log: () => {}, info: () => {} };

async function tempDir() {
  return mkdtemp(path.join(tmpdir(), "dlt-run-failures-"));
}

test("step outcomes count as success only when install, tests, and reporting all succeeded", () => {
  const ok = { npmCi: "success", browsers: "success", tests: "success", report: "success" };
  assert.equal(reportingStepsSucceeded(ok), true);
  assert.equal(reportingStepsSucceeded({ ...ok, browsers: "failure" }), false);
  assert.equal(reportingStepsSucceeded({ ...ok, tests: "skipped" }), false);
  assert.equal(reportingStepsSucceeded({ ...ok, report: "skipped" }), false);
  assert.equal(reportingStepsSucceeded({}), false);
});

test("the first failure stays green, the second alerts, and a success resets the count", async () => {
  const dir = await tempDir();
  const file = path.join(dir, "run-failures.json");
  const logs = [];
  try {
    const first = await recordRunOutcome({
      filePath: file, workSucceeded: false, cacheRestoreOk: true, info: () => {},
      log: (line) => logs.push(line)
    });
    assert.equal(first.exitCode, 0);
    assert.equal(first.alert, false);
    assert.equal(first.consecutiveFailures, 1);
    assert.equal((await loadFailureState(file)).consecutiveFailures, 1);

    const second = await recordRunOutcome({
      filePath: file, workSucceeded: false, cacheRestoreOk: true, ...silent
    });
    assert.equal(second.exitCode, 1);
    assert.equal(second.alert, true);
    assert.equal(second.consecutiveFailures, 2);
    assert.equal(ALERT_AFTER_CONSECUTIVE_FAILURES, 2);

    const third = await recordRunOutcome({
      filePath: file, workSucceeded: false, cacheRestoreOk: true, ...silent
    });
    assert.equal(third.exitCode, 1);
    assert.equal(third.consecutiveFailures, 3);

    const lines = [];
    const reset = await recordRunOutcome({
      filePath: file, workSucceeded: true, cacheRestoreOk: true, log: () => {},
      info: (line) => lines.push(line)
    });
    assert.equal(reset.exitCode, 0);
    assert.equal(reset.consecutiveFailures, 0);
    assert.deepEqual(lines, [JSON.stringify({ consecutiveFailures: 0 })]);
    assert.equal((await loadFailureState(file)).consecutiveFailures, 0);
    assert.match(logs[0], /consecutive failures: 1/);
    assert.equal(logs.join("\n").includes("processed"), false);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("a missing counter is zero, and a corrupt counter fails instead of being treated as zero", async () => {
  const dir = await tempDir();
  const file = path.join(dir, "run-failures.json");
  try {
    assert.equal((await loadFailureState(file)).consecutiveFailures, 0);
    assert.equal((await loadFailureState(file)).absent, true);
    for (const value of [
      "",
      "not json",
      "null",
      "[]",
      '{"version":1}',
      '{"version":2,"consecutiveFailures":1}',
      '{"version":1,"consecutiveFailures":-1}',
      '{"version":1,"consecutiveFailures":1.5}',
      '{"version":1,"consecutiveFailures":"1"}'
    ]) {
      await writeFile(file, value);
      await assert.rejects(loadFailureState(file), (error) => error.code === "FAILURE_STATE_UNREADABLE" && error.message === UNREADABLE_MESSAGE);
    }
    await rm(file);
    await mkdir(file);
    await assert.rejects(loadFailureState(file), (error) => error.code === "FAILURE_STATE_UNREADABLE");
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("an unreadable counter fails the run and the repair does not keep the old contents", async () => {
  const dir = await tempDir();
  const file = path.join(dir, "run-failures.json");
  try {
    await writeFile(file, '{"license":"SL999999"');
    const lines = [];
    const failed = await recordRunOutcome({
      filePath: file, workSucceeded: true, cacheRestoreOk: true, info: () => {},
      log: (line) => lines.push(line)
    });
    assert.equal(failed.exitCode, 1);
    assert.equal(failed.unreadable, true);
    assert.equal(lines.some((line) => line.includes("SL999999")), false);
    assert.equal(lines.includes(UNREADABLE_MESSAGE), true);
    const repaired = JSON.parse(await readFile(file, "utf8"));
    assert.equal(repaired.consecutiveFailures, ALERT_AFTER_CONSECUTIVE_FAILURES);
    assert.equal(JSON.stringify(repaired).includes("SL999999"), false);
    assert.deepEqual(Object.keys(repaired).sort(), ["consecutiveFailures", "updatedAt", "version"]);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("a failed ledger-cache restore fails loudly and does not create or rewrite the counter", async () => {
  const dir = await tempDir();
  const file = path.join(dir, "run-failures.json");
  const missing = path.join(dir, "missing", "run-failures.json");
  try {
    await recordRunOutcome({
      filePath: file, workSucceeded: false, cacheRestoreOk: true, ...silent
    });
    const before = await readFile(file, "utf8");
    const blocked = await recordRunOutcome({
      filePath: file, workSucceeded: false, cacheRestoreOk: false, ...silent
    });
    assert.equal(blocked.exitCode, 1);
    assert.equal(blocked.cacheUntrusted, true);
    assert.equal(await readFile(file, "utf8"), before);
    const absent = await recordRunOutcome({
      filePath: missing, workSucceeded: true, cacheRestoreOk: false, ...silent
    });
    assert.equal(absent.exitCode, 1);
    await assert.rejects(readFile(missing), (error) => error.code === "ENOENT");
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("the counter is stored beside the ledger and never changes completion history", async () => {
  const dir = await tempDir();
  const ledgerFile = path.join(dir, "processed.json");
  const failureFile = path.join(dir, "run-failures.json");
  try {
    const ledger = {
      version: 1,
      processed: {
        fingerprint: { status: "submitted", dbprCourseNumber: "0025288", submittedAt: "2026-12-10T00:00:00.000Z" }
      },
      notifiedExceptions: {}
    };
    await saveLedger(ledgerFile, ledger);
    const before = await readFile(ledgerFile, "utf8");
    const result = await recordRunOutcome({
      filePath: failureFile, workSucceeded: false, cacheRestoreOk: true, ...silent
    });
    assert.equal(result.exitCode, 0);
    assert.equal(await readFile(ledgerFile, "utf8"), before);
    const loaded = await loadLedger(ledgerFile, { required: true });
    assert.deepEqual(loaded.processed, ledger.processed);
    assert.equal(JSON.stringify(JSON.parse(await readFile(failureFile, "utf8"))).includes("fingerprint"), false);
    assert.equal(JSON.stringify(JSON.parse(await readFile(failureFile, "utf8"))).includes("0025288"), false);

    const untouched = await recordRunOutcome({
      filePath: ledgerFile, workSucceeded: false, cacheRestoreOk: true, ...silent
    });
    assert.equal(untouched.exitCode, 1);
    assert.equal(await readFile(ledgerFile, "utf8"), before);
    assert.deepEqual((await loadLedger(ledgerFile, { required: true })).processed, ledger.processed);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("workflow env maps onto the counter request and refuses the ledger filename", () => {
  const env = {
    FAILURE_STATE_PATH: ".state/run-failures.json",
    NPM_CI_OUTCOME: "success",
    BROWSERS_OUTCOME: "success",
    TESTS_OUTCOME: "success",
    REPORT_OUTCOME: "success",
    CACHE_RESTORE_OUTCOME: "success"
  };
  assert.deepEqual(outcomeRequestFromEnv(env), {
    filePath: ".state/run-failures.json",
    workSucceeded: true,
    cacheRestoreOk: true
  });
  assert.equal(outcomeRequestFromEnv({ ...env, BROWSERS_OUTCOME: "failure" }).workSucceeded, false);
  assert.equal(outcomeRequestFromEnv({ ...env, CACHE_RESTORE_OUTCOME: "failure" }).cacheRestoreOk, false);
  assert.throws(() => outcomeRequestFromEnv({ ...env, FAILURE_STATE_PATH: ".state/processed.json" }), /reporting ledger/);
  assert.throws(() => outcomeRequestFromEnv({ ...env, FAILURE_STATE_PATH: "" }), /reporting ledger/);
});

test("an indefinite work result is not recorded as success", async () => {
  const dir = await tempDir();
  const file = path.join(dir, "run-failures.json");
  try {
    await assert.rejects(recordRunOutcome({
      filePath: file, workSucceeded: "false", cacheRestoreOk: true, ...silent
    }), /definite success or failure/);
    await assert.rejects(readFile(file), (error) => error.code === "ENOENT");
  } finally { await rm(dir, { recursive: true, force: true }); }
});
