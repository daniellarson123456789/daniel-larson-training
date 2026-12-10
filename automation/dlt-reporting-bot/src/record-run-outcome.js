import { outcomeRequestFromEnv, recordRunOutcome } from "./run-failures.js";

// Records the streak after the reporting steps. Exit 0 on success and on the
// first failure. Exit 1 when the streak reaches 2, or when the counter cannot
// be read. Never writes the completion ledger.
try {
  const request = outcomeRequestFromEnv(process.env);
  const result = await recordRunOutcome(request);
  process.exitCode = result.exitCode;
} catch (error) {
  console.error(error instanceof Error ? error.message : "Could not record the run outcome.");
  process.exitCode = 1;
}
