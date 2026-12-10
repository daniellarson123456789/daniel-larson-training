import fs from "node:fs/promises";
import path from "node:path";

// Consecutive workflow failures only. This is not the completion ledger.
// Callers may write this counter. They must not mark a student as reported.
export const FAILURE_STATE_VERSION = 1;
export const ALERT_AFTER_CONSECUTIVE_FAILURES = 2;
export const UNREADABLE_MESSAGE = "Failure-state file cannot be read; refusing to hide a workflow failure.";
export const LEDGER_FILENAME = "processed.json";

const MAX_COUNT = Number.MAX_SAFE_INTEGER;

function unreadable(cause) {
  const error = new Error(UNREADABLE_MESSAGE);
  error.code = "FAILURE_STATE_UNREADABLE";
  if (cause) error.cause = cause;
  return error;
}

export function assertFailureStatePath(filePath) {
  if (typeof filePath !== "string" || filePath.length === 0 || path.basename(filePath) === LEDGER_FILENAME) {
    throw new Error("Failure-state path is missing or points at the reporting ledger.");
  }
}

function isCount(value) {
  return Number.isInteger(value) && value >= 0 && value <= MAX_COUNT;
}

function isValidState(parsed) {
  return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
    && parsed.version === FAILURE_STATE_VERSION
    && isCount(parsed.consecutiveFailures);
}

export async function loadFailureState(filePath) {
  assertFailureStatePath(filePath);
  let text;
  try {
    text = await fs.readFile(filePath, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") {
      return { version: FAILURE_STATE_VERSION, consecutiveFailures: 0, absent: true };
    }
    throw unreadable(error);
  }
  try {
    const parsed = JSON.parse(text);
    if (!isValidState(parsed)) throw unreadable();
    return { version: FAILURE_STATE_VERSION, consecutiveFailures: parsed.consecutiveFailures, absent: false };
  } catch (error) {
    if (error.code === "FAILURE_STATE_UNREADABLE") throw error;
    throw unreadable(error);
  }
}

export async function saveFailureState(filePath, state) {
  assertFailureStatePath(filePath);
  if (!isValidState(state)) throw unreadable();
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const temp = `${filePath}.tmp`;
  const body = {
    version: FAILURE_STATE_VERSION,
    consecutiveFailures: state.consecutiveFailures,
    updatedAt: new Date().toISOString()
  };
  await fs.writeFile(temp, `${JSON.stringify(body, null, 2)}\n`, { mode: 0o600 });
  await fs.rename(temp, filePath);
}

export function reportingStepsSucceeded(outcomes) {
  return outcomes?.npmCi === "success"
    && outcomes?.browsers === "success"
    && outcomes?.tests === "success"
    && outcomes?.report === "success";
}

export function ledgerCacheRestored(outcome) {
  return outcome === "success";
}

export function outcomeRequestFromEnv(env) {
  assertFailureStatePath(env.FAILURE_STATE_PATH);
  return {
    filePath: env.FAILURE_STATE_PATH,
    workSucceeded: reportingStepsSucceeded({
      npmCi: env.NPM_CI_OUTCOME,
      browsers: env.BROWSERS_OUTCOME,
      tests: env.TESTS_OUTCOME,
      report: env.REPORT_OUTCOME
    }),
    cacheRestoreOk: ledgerCacheRestored(env.CACHE_RESTORE_OUTCOME)
  };
}

export async function recordRunOutcome({
  filePath,
  workSucceeded,
  cacheRestoreOk,
  log = console.error,
  info = console.log
}) {
  if (workSucceeded !== true && workSucceeded !== false) {
    throw new Error("Run outcome was not a definite success or failure.");
  }
  if (cacheRestoreOk !== true) {
    log("Reporting ledger cache could not be restored, so the failure count cannot be trusted. Failing this run.");
    return { exitCode: 1, alert: true, cacheUntrusted: true };
  }
  let previous;
  try {
    previous = await loadFailureState(filePath);
  } catch (error) {
    log(error instanceof Error ? error.message : UNREADABLE_MESSAGE);
    try {
      await saveFailureState(filePath, {
        version: FAILURE_STATE_VERSION,
        consecutiveFailures: ALERT_AFTER_CONSECUTIVE_FAILURES
      });
    } catch {
      log("Failure state could not be repaired.");
    }
    return { exitCode: 1, alert: true, unreadable: true };
  }
  const consecutiveFailures = workSucceeded ? 0 : previous.consecutiveFailures + 1;
  await saveFailureState(filePath, { version: FAILURE_STATE_VERSION, consecutiveFailures });
  if (workSucceeded) {
    info(JSON.stringify({ consecutiveFailures: 0 }));
    return { exitCode: 0, alert: false, consecutiveFailures: 0 };
  }
  if (consecutiveFailures < ALERT_AFTER_CONSECUTIVE_FAILURES) {
    log(`Reporting run failed (consecutive failures: ${consecutiveFailures}). This run stays green. The next consecutive failure will fail the workflow.`);
    return { exitCode: 0, alert: false, consecutiveFailures };
  }
  log(`Reporting run failed ${consecutiveFailures} times in a row.`);
  return { exitCode: 1, alert: true, consecutiveFailures };
}
