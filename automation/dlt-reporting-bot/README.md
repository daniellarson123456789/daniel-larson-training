# Daniel Larson Training reporting bot

This bot polls Thinkific for the three required license-information survey answers and a passing final-exam submission. It maps the completion to the approved DBPR course, enters the attendee in the DBPR Education Provider Reporting Portal, waits for the portal's success message, and then emails the student.

## Website deployment protection

The live FastPass website is maintained separately from this repository's older website source. Root `vercel.json` disables automatic Vercel deployments from `main`, so reporting-bot updates cannot replace that live site. GitHub Actions reporting and direct Vercel CLI/API deployments are unaffected. Only re-enable Git deployment after reconciling the website source with the intended live version.

## Reporting safeguards

The initial state is guarded. `REPORTING_ENABLED` must equal the exact production phrase in `src/config.js` before the DBPR Submit button can be clicked. `SL123` and the student name `test test` are permanently blocked in code.

## Confirmed mappings

| Thinkific course | Thinkific ID | DBPR course |
| --- | ---: | ---: |
| 14CE EXAM PASS | 2436207 | 0028050 |
| POST EXAM PASS | 2436300 | 0025288 |
| BROKER POST EXAM PASS | 3313434 | 0031262 |

## Required encrypted secrets

- `THINKIFIC_API_TOKEN`
- `DBPR_USERNAME`
- `DBPR_PASSWORD`
- `SMTP_USER`
- `SMTP_APP_PASSWORD`
- `LEDGER_HMAC_KEY` — a long random value used to store only non-reversible completion fingerprints
- `REPORTING_ENABLED` — leave unset for dry runs; production requires the exact phrase defined in `src/config.js`

The scheduled job also requires the repository variable `DLT_REPORTING_BOT_ENABLED=true`. Leave it unset until the manual dry run is clean.

GitHub emails when this workflow fails. A single failed run does not fail the job. Browser install is retried, and Thinkific network and authorization errors are retried, before the run is counted. If it still fails, the job stays green and records one consecutive failure in `.state/run-failures.json`, saved in the same Actions cache as the ledger. The job fails, which is what sends the email, only when two or more runs fail in a row. A successful run resets that count. If the counter file cannot be read, the job fails immediately instead of assuming the count is zero. The counter is not the completion ledger. A failed run still does not mark a student as reported.

The report job is pinned to `ubuntu-24.04`. `ubuntu-latest` is rolling onto Ubuntu 26.04, which no longer ships the font packages Playwright 1.63 installs, so the browser install fails before any reporting. Successful runs were already on the 24.04 image.

The workflow keeps its HMAC-only duplicate ledger in an Actions cache and requires that history on every run. Missing or corrupt history stops reporting; do not replace it with an empty file. Recent exams are polled for 48 hours, with preceding surveys available across the full 30-day matching window. A query reaching the current 100-record limit stops for review instead of silently ignoring records. DBPR's official upload and processing-result emails remain the authoritative receipts in the provider mailbox.

Missing-information notices are sent once per exam and reason. Successfully delivered notices are recorded as HMAC fingerprints in the ledger. Delivery failures remain eligible for a later notification attempt.

An external cron-job.org trigger dispatches this workflow every 10 minutes with the `production` option, so those dispatched runs do live reporting. The GitHub cron `*/10 * * * *` is kept as a backup, because GitHub can delay or drop scheduled jobs. A separate read-only health check should verify that a successful LIVE scheduled report job has completed within the preceding two hours, including a successfully saved reporting ledger, and alert on missing execution, failed or unexpectedly skipped jobs, non-live mode, or substantive reporting and email errors. Push-triggered dry runs and manual runs do not count as successful scheduled reporting. Disable automatic runs by setting `DLT_REPORTING_BOT_ENABLED=false`. The variable only gates scheduled runs; manual production runs still require the explicit production option and the authorization secret.

If the bot clicks **Submit** but cannot verify DBPR's response, it marks the record for manual review and will not retry it automatically. A confirmed DBPR submission is saved before student email is attempted, so an email outage cannot trigger a duplicate filing.

## First run

1. Add the encrypted secrets except `REPORTING_ENABLED`.
2. Run **DLT reporting bot** manually with `production` off.
3. Review the dry-run output. It contains counts and redacted record previews only.
4. Verify that `test test / SL123` is rejected.
5. Add `REPORTING_ENABLED` only after a real, verified completion is available for the first controlled production run.
6. Set `DLT_REPORTING_BOT_ENABLED=true` only when the scheduled production run is ready to go live.

## License prefix recovery (proposed, not live)

Some students type only the digits of their license in the license-information survey. When a passing exam fails only because the license lacks the SL, BK, or BL prefix, the bot now tries to recover it:

- Letter O typed where a zero belongs (in the digits part only), and dash variants, are cleaned up.
- A digits-only answer is completed only when DBPR's public real-estate license file (REALESTATE2501LICENSE_1.csv) contains exactly one license with those digits, that license's last name and first name match the names the student entered, and the license type fits the course (broker post-licensing: BK or BL; sales post-licensing: SL; CE: any).
- If the file cannot be read, the digits are not found, the name differs, or the type does not fit, the record stays an exception and Daniel still gets the existing FAILED notice.
- Prefix-only answers ("SL", "BK") and answers with extra text cannot be recovered by this step; they continue to the license lookup by student name below.

The run log adds `licenseRecovery` counts only, never student data. No email is sent to students about a bad license entry.

## Bad name recovery (proposed, not live)

Some students type their name wrong in the license-information survey, for example their full name "LAST, FIRST M" in both name fields. When a passing exam fails only because the supplied first or last name is invalid (unsupported characters, missing, or too long), the bot now tries to recover it:

- It reads the first and last name on the student's Thinkific account by student email, using the existing Thinkific token and a read-only lookup. No new service or secret is needed.
- Those account names are used only when DBPR's public real-estate license file shows exactly one license for the license number the student supplied, that license's last name and first given name match the Thinkific account name, and the license type fits the course.
- If the account cannot be read, the license is not found or ambiguous, the name differs, or the type does not fit, the record stays an exception and Daniel still gets the existing FAILED notice.
- Correctly entered names never trigger this step, so they cause no new lookups.

Recovered records join the normal queue, so the completion ledger, manual-submission reconciliation and duplicate checks apply unchanged. The run log adds `nameRecovery` counts only, never student data.

## License lookup by student name (proposed, not live)

After license prefix recovery and Thinkific name recovery, the bot makes one final attempt when the supplied license is missing, malformed, absent from DBPR's public license file, or listed under a different name.

- Digits-only licenses resolved by prefix recovery, and records already resolved by Thinkific name recovery, are left as they are.
- All other pending records with a well-formed license are checked against the same free public DBPR license file before reporting, because a typo can still look like a valid license number. A correct license is reported exactly as entered and never triggers a name search or a Thinkific account lookup. This verification read is shared by all pending records in the run and is skipped when there is nothing to check.
- If the license fails, the bot searches for the survey first and last name. If the survey name was invalid, it uses the Thinkific account name already read by the name-recovery step. DBPR names are stored as "LAST, FIRST MIDDLE"; the search compares the last name and first given name.
- The license is used only when exactly one license matches that name and has a type that fits the course (broker post-licensing: BK or BL; sales post-licensing: SL; CE: any).
- If several licenses match and the student supplied a middle initial or middle name, the bot narrows the results to licenses with that middle name. It uses the result only if exactly one remains. A supplied middle name that conflicts with the state's record also prevents recovery.
- If there is no match, several matches, or only a license of the wrong type, the record stays or becomes an exception, is not submitted, and Daniel gets the existing FAILED notice.
- If the public file cannot be read or contains no readable licenses, nothing is recovered by this step. Existing exceptions remain exceptions, and well-formed licenses follow the previous reporting path.
- Already processed records and records reconciled as manual submissions are skipped. Manual submissions are reconciled again after recovery. Records still pass through the same completion ledger and duplicate checks.

This step adds no service, secret or cost. The run log adds `licenseNameLookup` counts only, never student data. Tests run with `npm test`, and DBPR reporting remains a dry run unless `REPORTING_ENABLED` is set.

All recovery steps in one run share a single in-memory download of the public license file.
