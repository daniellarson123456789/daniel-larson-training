import path from "node:path";
import { COURSE_MAP, reportingMode } from "./config.js";
import { fetchThinkificData } from "./thinkific.js";
import { candidateKey, matchCandidates } from "./records.js";
import { loadDbprLicenses, recoverLicenseExceptions } from "./license-recovery.js";
import { createSharedLicenseFileFetch } from "./license-file-cache.js";
import { recoverNameExceptions } from "./name-recovery.js";
import { recoverLicensesByName } from "./license-name-lookup.js";
import { loadLedger, markProcessed, pruneLedger, saveLedger, unnotifiedExceptions, markExceptionsNotified } from "./ledger.js";
import { reportToDbpr } from "./dbpr.js";
import { sendAdminNotice, sendStudentConfirmation } from "./email.js";
import { notifyWithoutBlocking } from "./mail-delivery.js";
import { dbprFailureAttachments } from "./dbpr-diagnostics.js";
import { reconcileManualSubmissions } from "./manual-submissions.js";
import { exceptionNotice } from "./exception-notice.js";
import { sendFastPassReview } from "./email.js";
import { markReviewEmail, runFastPassReview, thinkificRestClient } from "./fastpass-review.js";

const ledgerPath = process.env.LEDGER_PATH || path.resolve(".state/processed.json");

async function main() {
  const mode = reportingMode(process.env);
  console.log(JSON.stringify({ reportingMode: mode }));
  const ledger = await loadLedger(ledgerPath, { required: process.env.LEDGER_REQUIRED === "true" });
  pruneLedger(ledger);
  const data = await fetchThinkificData(process.env.THINKIFIC_API_TOKEN);

  const quizzes = data.quizzes
    .filter((quiz) => COURSE_MAP[String(quiz.courseId)])
    .filter((quiz) => /exam|final/i.test(String(quiz.quiz?.name ?? "")));

  const matched = matchCandidates(quizzes, data.surveys);
  // Rescue license answers that only lack the SL/BK/BL prefix, and only when
  // DBPR's public license file confirms the digits belong to the named student.
  const sharedLicenseFetch = createSharedLicenseFileFetch();
  const loadLicenses = (wanted) => loadDbprLicenses(wanted, { fetchImpl: sharedLicenseFetch });
  const licenseResult = await recoverLicenseExceptions(matched, quizzes, data.surveys, { loadLicenses });
  const licenseRecovery = licenseResult.stats;
  // Rescue records whose supplied NAME is invalid, and only then: use the
  // Thinkific account name, and only when DBPR's public license file confirms
  // the supplied license belongs to that account name.
  const nameResult = await recoverNameExceptions(licenseResult, quizzes, data.surveys, { loadLicenses });
  const { stats: nameRecovery } = nameResult;
  let { matches, exceptions } = nameResult;
  // Persist verified manual submissions before constructing the reporting queue.
  // These candidates must not trigger another DBPR filing or student email.
  let manuallyReconciled = reconcileManualSubmissions(ledger, matches, process.env.LEDGER_HMAC_KEY);
  if (manuallyReconciled) await saveLedger(ledgerPath, ledger);
  // Final fallback: search the same public DBPR file by the student's name.
  // Already reported and manually reconciled records are skipped.
  const licenseNameLookupResult = await recoverLicensesByName(
    { matches, exceptions }, quizzes, data.surveys,
    {
      fetchImpl: sharedLicenseFetch,
      isProcessed: (quiz, survey) => {
        if (!process.env.LEDGER_HMAC_KEY) return false;
        const key = candidateKey({
          thinkificCourseId: String(survey.course?.id ?? ""),
          quizSubmissionId: String(quiz.id),
          userId: String(quiz.user?.gid ?? survey.user?.gid ?? "")
        }, process.env.LEDGER_HMAC_KEY);
        return Boolean(ledger.processed[key]);
      }
    }
  );
  matches = licenseNameLookupResult.matches;
  exceptions = licenseNameLookupResult.exceptions;
  const licenseNameLookup = licenseNameLookupResult.stats;
  if (licenseNameLookup.recovered) {
    const recoveredManual = reconcileManualSubmissions(ledger, matches, process.env.LEDGER_HMAC_KEY);
    if (recoveredManual) {
      manuallyReconciled += recoveredManual;
      await saveLedger(ledgerPath, ledger);
    }
  }
  const pending = matches.filter((candidate) => !ledger.processed[candidateKey(candidate, process.env.LEDGER_HMAC_KEY)]);
  const exceptionReasons = exceptions.reduce((counts, item) => {
    counts[item.reason] = (counts[item.reason] ?? 0) + 1;
    return counts;
  }, {});

  console.log(JSON.stringify({
    surveys: data.surveys.length,
    lookupUsers: data.userCount,
    passingMatches: matches.length,
    pending: pending.length,
    manuallyReconciled,
    exceptions: exceptions.length,
    exceptionReasons,
    licenseRecovery,
    nameRecovery,
    licenseNameLookup,
    exceptionDiagnostics: exceptions
      .filter((item) => item.diagnostics)
      .map((item) => item.diagnostics)
  }));

  const newExceptions = unnotifiedExceptions(ledger, exceptions, process.env.LEDGER_HMAC_KEY);
  if (newExceptions.length && process.env.SMTP_USER) {
    const notice = exceptionNotice(newExceptions);
    const delivered = await notifyWithoutBlocking(() => sendAdminNotice(notice.subject, notice.lines));
    if (delivered) {
      markExceptionsNotified(ledger, newExceptions, process.env.LEDGER_HMAC_KEY);
      await saveLedger(ledgerPath, ledger);
    }
  }

  for (const candidate of pending) {
    const key = candidateKey(candidate, process.env.LEDGER_HMAC_KEY);
    try {
      const result = await reportToDbpr(candidate);
      if (result.status === "submitted") {
        // Persist the successful DBPR submission before attempting email. An
        // email outage must never cause the state filing to be repeated.
        markProcessed(ledger, key, result);
        await saveLedger(ledgerPath, ledger);

        try {
          await sendStudentConfirmation(candidate);
          try { markReviewEmail(ledger, candidate.studentEmail, process.env.LEDGER_HMAC_KEY, "dbpr-confirmation"); } catch {}
          await sendAdminNotice("DBPR submission accepted", [
            `Course: ${candidate.thinkificCourseName}`,
            `DBPR course: ${candidate.dbprCourseNumber}`,
            `License: ${candidate.license.full}`,
            "",
            result.receiptText
          ]);
        } catch (emailError) {
          console.error(`DBPR submission was saved, but email failed: ${emailError.message}`);
        }
      } else {
        console.log(JSON.stringify({ status: "dry_run", preview: result.preview }));
      }
    } catch (error) {
      if (error.code === "DBPR_SUBMISSION_UNCERTAIN") {
        // The Submit click occurred but confirmation could not be verified.
        // Hold the record so a retry cannot create a duplicate filing.
        markProcessed(ledger, key, {
          status: "needs_manual_review",
          dbprCourseNumber: candidate.dbprCourseNumber
        });
        await saveLedger(ledgerPath, ledger);
        console.error(`DBPR result needs manual review for quiz ${candidate.quizSubmissionId}: ${error.message}`);
        if (process.env.SMTP_USER) {
          try {
            await sendAdminNotice("DBPR submission needs manual review", [
              `Quiz submission: ${candidate.quizSubmissionId}`,
              `Course: ${candidate.thinkificCourseName}`,
              `License: ${candidate.license.full}`,
              `Reason: ${error.message}`,
              "Do not resubmit until the DBPR result email and portal status are checked."
            ], process.env, dbprFailureAttachments(error));
          } catch {}
        }
        continue;
      }
      throw error;
    }
  }
  await saveLedger(ledgerPath, ledger);

  // Isolated FastPass review step: runs after DBPR reporting is saved and can
  // never fail the reporting run. Logs counts only.
  try {
    await runFastPassReview({
      ledger,
      env: process.env,
      mode,
      request: thinkificRestClient(process.env.THINKIFIC_API_TOKEN),
      send: (student) => sendFastPassReview(student),
      save: () => saveLedger(ledgerPath, ledger)
    });
  } catch (error) {
    console.error(JSON.stringify({ fastpassReview: { status: "skipped_after_error", code: error.code || "unexpected_error" } }));
  }
}

main().catch(async (error) => {
  console.error(error.stack || error.message);
  if (process.env.SMTP_USER) {
    try {
      await sendAdminNotice("DLT reporting bot failed", [error.message], process.env, dbprFailureAttachments(error));
    } catch {}
  }
  process.exitCode = 1;
});
