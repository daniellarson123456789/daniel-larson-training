import test from "node:test";
import assert from "node:assert/strict";
import { candidateKey, matchCandidates } from "../src/records.js";
import { loadDbprLicenses, recoverLicenseExceptions, LICENSE_FORMAT_ERROR } from "../src/license-recovery.js";
import { recoverNameExceptions } from "../src/name-recovery.js";
import { LICENSE_LOOKUP_FAILED, recoverLicensesByName } from "../src/license-name-lookup.js";
import { reportToDbpr } from "../src/dbpr.js";
import { exceptionNotice } from "../src/exception-notice.js";
import { manualSubmissionFingerprint, reconcileManualSubmissions } from "../src/manual-submissions.js";

function row(name, license) {
  const cols = Array(21).fill("");
  cols[0] = "2501 Real Estate Broker or Sales";
  cols[1] = name;
  cols[12] = "Current";
  cols[13] = "Active";
  cols[17] = license;
  return cols.map((c) => JSON.stringify(c)).join(",");
}

const csv = [
  row("EXAMPLE, JANE Q", "SL7654321"),
  row("OTHER, PERSON", "SL1111111"),
  row("SMITH, JOHN A", "SL2220001"),
  row("SMITH, JOHN B", "SL2220002"),
  row("SMITH, JOHN B", "SL2220003"),
  row("DUPONT, MARY", "SL2220004"),
  row("DUPONT, MARY", "SL2220005"),
  row("BROKER, BILL", "BK3330001"),
  row("SQUILLACE, JESSE A", "SL3245607"),
  row("MIDDLE, ANN CAROL", "SL4440001"),
  row("MIDDLE, ANN BETH", "SL4440002"),
  row("BLOCKED, BLAKE", "SL123")
].join("\r\n") + "\r\n";

function survey({ first = "Jane", last = "Example", license = "SL9999999", course = "2436207" } = {}) {
  const nodes = [
    { question: { prompt: "What is your last name?" }, textResponse: last },
    { question: { prompt: "What is your first name?" }, textResponse: first }
  ];
  if (license !== undefined) nodes.push({ question: { prompt: "License number" }, textResponse: license });
  return {
    id: "survey-1",
    completedAt: "2026-12-29T12:00:00Z",
    course: { id: course },
    user: { gid: "student-1", email: "student@example.com" },
    userAnswers: { nodes }
  };
}

async function run(values = {}, { account = null, body = csv, fail = false, isProcessed } = {}) {
  const s = survey(values);
  const q = {
    id: "quiz-1", courseId: s.course.id, completedAt: "2026-12-29T13:00:00Z", passed: true,
    user: { gid: "student-1", email: "student@example.com" }
  };
  const calls = { accounts: 0, earlierFiles: 0, finalFiles: 0 };
  const loadLicenses = (wanted) => {
    calls.earlierFiles += 1;
    return loadDbprLicenses(wanted, { fetchImpl: async () => new Response(body) });
  };
  const licensed = await recoverLicenseExceptions(matchCandidates([q], [s]), [q], [s], { loadLicenses });
  const named = await recoverNameExceptions(licensed, [q], [s], {
    lookupAccountName: async () => { calls.accounts += 1; return account; },
    loadLicenses
  });
  const result = await recoverLicensesByName(named, [q], [s], {
    fetchImpl: async () => {
      calls.finalFiles += 1;
      if (fail) throw new Error("offline");
      return new Response(body);
    },
    ...(isProcessed ? { isProcessed } : {})
  });
  return { ...result, calls, before: named, s, q };
}

test("wrong well-formed license with one name match resolves to that license", async () => {
  const r = await run({ license: "SL9999999" });
  assert.equal(r.exceptions.length, 0);
  assert.equal(r.matches[0].license.full, "SL7654321");
  assert.equal(r.matches[0].firstName, "Jane");
  assert.equal(r.stats.recovered, 1);
  assert.equal(r.calls.accounts, 0);
  assert.equal(candidateKey(r.matches[0], "k"), candidateKey(r.before.matches[0], "k"));
});

test("license belonging to another person triggers a name search", async () => {
  const r = await run({ license: "SL1111111" });
  assert.equal(r.matches[0].license.full, "SL7654321");
  assert.equal(r.stats.searched, 1);
});

test("missing, malformed and unresolved digits-only licenses use the name search", async () => {
  for (const license of ["", null, undefined, "SL", "I forgot", "8888888", "1111111"]) {
    const r = await run({ license });
    assert.equal(r.matches.length, 1, String(license));
    assert.equal(r.matches[0].license.full, "SL7654321", String(license));
    assert.equal(r.exceptions.length, 0);
  }
});

test("common name with multiple matches stays an exception and sends the failure notice", async () => {
  const r = await run({ first: "John", last: "Smith", license: "" });
  assert.equal(r.matches.length, 0);
  assert.equal(r.exceptions.length, 1);
  assert.equal(r.exceptions[0].reason, LICENSE_FORMAT_ERROR);
  assert.equal(r.stats.ambiguous, 1);
  assert.match(exceptionNotice(r.exceptions).subject, /^FAILED/);

  const formatted = await run({ first: "Mary", last: "Dupont", license: "SL9999999" });
  assert.equal(formatted.matches.length, 0);
  assert.equal(formatted.exceptions[0].reason, LICENSE_LOOKUP_FAILED);
  assert.match(exceptionNotice(formatted.exceptions).lines.join("\n"), /SL9999999/);
});

test("no name match stays an exception", async () => {
  const r = await run({ first: "Nobody", last: "Unknown", license: "bad" });
  assert.equal(r.matches.length, 0);
  assert.equal(r.exceptions.length, 1);
  assert.equal(r.stats.noMatch, 1);
});

test("a name match whose license type does not fit the course fails", async () => {
  const r = await run({ first: "Bill", last: "Broker", license: "SL9999999", course: "2436300" });
  assert.equal(r.matches.length, 0);
  assert.equal(r.exceptions.length, 1);
  assert.equal(r.stats.typeMismatch, 1);

  const sales = await run({ course: "3313434", license: "bad" });
  assert.equal(sales.matches.length, 0);
  assert.equal(sales.stats.typeMismatch, 1);
});

test("correct license is unchanged and causes no name search or account lookup", async () => {
  const r = await run({ license: "SL7654321" });
  assert.equal(r.matches.length, 1);
  assert.equal(r.matches[0], r.before.matches[0]);
  assert.deepEqual(r.exceptions, []);
  assert.equal(r.stats.searched, 0);
  assert.equal(r.stats.recovered, 0);
  assert.equal(r.calls.accounts, 0);
  assert.equal(r.calls.earlierFiles, 0);
  // One shared read of the public file is needed to detect well-formed wrong
  // numbers. It does not change or search by name for a correct license.
  assert.equal(r.calls.finalFiles, 1);
});

test("correct license with extra name matches for that student is unchanged", async () => {
  const r = await run({ first: "John", last: "Smith", license: "SL2220001" });
  assert.equal(r.matches[0], r.before.matches[0]);
  assert.equal(r.stats.searched, 0);
});

test("digits-only license is still resolved by prefix recovery first", async () => {
  const r = await run({ license: "7654321" });
  assert.equal(r.calls.earlierFiles, 1);
  assert.equal(r.matches[0].license.full, "SL7654321");
  assert.equal(r.matches[0], r.before.matches[0]);
  assert.equal(r.stats.searched, 0);
  assert.equal(r.calls.finalFiles, 0);

  // Prefix recovery also wins when a name-only search would be ambiguous.
  const common = await run({ first: "Mary", last: "Dupont", license: "2220005" });
  assert.equal(common.matches[0].license.full, "SL2220005");
  assert.equal(common.stats.searched, 0);
  assert.equal(common.calls.finalFiles, 0);
});

test("bad name and bad license use the Thinkific name, then search by that name", async () => {
  for (const license of ["", "not known", "SL9999999", "8888888", "SL1111111"]) {
    const r = await run(
      { first: "SQUILLACE, JESSE A", last: "SQUILLACE, JESSE A", license },
      { account: { firstName: "Jesse", lastName: "Squillace" } }
    );
    assert.equal(r.calls.accounts, 1);
    assert.equal(r.matches.length, 1, license);
    assert.equal(r.matches[0].firstName, "Jesse");
    assert.equal(r.matches[0].lastName, "Squillace");
    assert.equal(r.matches[0].license.full, "SL3245607");
  }
});

test("bad name without a usable Thinkific account stays an exception", async () => {
  const r = await run({ first: "EXAMPLE, JANE", last: "EXAMPLE, JANE", license: "" });
  assert.equal(r.matches.length, 0);
  assert.equal(r.exceptions.length, 1);
  assert.equal(r.calls.finalFiles, 0);
});

test("bad name with a correct license is still resolved by name recovery only", async () => {
  const r = await run(
    { first: "SQUILLACE, JESSE A", last: "SQUILLACE, JESSE A", license: "SL3245607" },
    { account: { firstName: "Jesse", lastName: "Squillace" } }
  );
  assert.equal(r.matches[0], r.before.matches[0]);
  assert.equal(r.calls.finalFiles, 0);
});

test("middle name or initial narrows multiple matches only when it identifies one", async () => {
  const initial = await run({ first: "John A", last: "Smith" });
  assert.equal(initial.matches[0].license.full, "SL2220001");
  const full = await run({ first: "Ann", last: "Middle" });
  assert.equal(full.matches.length, 0);
  const named = await run({ first: "Ann Carol", last: "Middle" });
  assert.equal(named.matches[0].license.full, "SL4440001");
  const stillAmbiguous = await run({ first: "John B", last: "Smith" });
  assert.equal(stillAmbiguous.matches.length, 0);
  const conflict = await run({ first: "Jane", last: "Example" });
  assert.equal(conflict.matches.length, 1);
  const mismatch = await run({ first: "Jane Z", last: "Example" });
  assert.equal(mismatch.matches.length, 0);
});

test("blocked test records are never recovered", async () => {
  const supplied = await run({ license: "SL123" });
  assert.equal(supplied.matches.length, 0);
  assert.equal(supplied.calls.finalFiles, 0);
  const pulled = await run({ first: "Blake", last: "Blocked", license: "bad" });
  assert.equal(pulled.matches.length, 0);
  assert.equal(pulled.stats.blocked, 1);
  const tester = await run({ first: "Test", last: "Test", license: "" });
  assert.equal(tester.matches.length, 0);
});

test("already processed records are skipped without reading the license file", async () => {
  for (const license of ["SL7654321", "bad"]) {
    const r = await run({ license }, { isProcessed: () => true });
    assert.equal(r.calls.finalFiles, 0);
    assert.deepEqual(r.matches, r.before.matches);
    assert.deepEqual(r.exceptions, r.before.exceptions);
  }
});

test("unreadable or empty license file does not recover anything", async () => {
  for (const opts of [{ fail: true }, { body: "<html>unavailable</html>" }]) {
    const r = await run({ license: "bad" }, opts);
    assert.equal(r.matches.length, 0);
    assert.equal(r.exceptions.length, 1);
    assert.equal(r.stats.lookupFailed, true);
    const formatted = await run({ license: "SL9999999" }, opts);
    assert.equal(formatted.matches[0], formatted.before.matches[0]);
    assert.equal(formatted.stats.lookupFailed, true);
  }
});

test("recovered license keeps manual-submission duplicate protection and dry-run behavior", async () => {
  const r = await run({ license: "bad" });
  const c = r.matches[0];
  const ledger = { version: 1, processed: {}, notifiedExceptions: {} };
  const receipts = new Map([[manualSubmissionFingerprint(c), "2026-12-29T14:00:00Z"]]);
  assert.equal(reconcileManualSubmissions(ledger, [c], "k", receipts), 1);
  assert.equal(ledger.processed[candidateKey(c, "k")].status, "manually_submitted");
  assert.equal((await reportToDbpr(c, {})).status, "dry_run");
  assert.doesNotMatch(JSON.stringify(r.stats), /Jane|Example|7654321|student@/i);
});
