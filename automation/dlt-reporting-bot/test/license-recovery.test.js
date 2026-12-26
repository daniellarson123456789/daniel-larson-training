import test from "node:test";
import assert from "node:assert/strict";
import { matchCandidates } from "../src/records.js";
import {
  confirmDigitsOnly,
  digitsOnlyLicense,
  loadDbprLicenses,
  recoverLicenseExceptions,
  tidyLicense
} from "../src/license-recovery.js";

function survey({ first = "Jane", last = "Example", license, course = "3313434" } = {}) {
  return {
    id: "survey-1",
    completedAt: "2026-12-25T18:00:00Z",
    course: { id: course, name: "course" },
    user: { gid: "student-1", email: "student@example.com" },
    userAnswers: { nodes: [
      { question: { prompt: "What is your real estate license number, including the SL, BK, or BL prefix?" }, textResponse: license },
      { question: { prompt: "What is your last name, exactly as shown on your Florida real estate license?" }, textResponse: last },
      { question: { prompt: "What is your first name, exactly as shown on your Florida real estate license?" }, textResponse: first }
    ] }
  };
}
function quiz(course = "3313434") {
  return { id: "quiz-1", courseId: course, completedAt: "2026-12-25T19:00:00Z", passed: true, user: { gid: "student-1", email: "student@example.com" } };
}

const csv = [
  '"2501 Real Estate Broker or Sales","EXAMPLE, JANE Q","","BK Broker","1 MAIN ST","","","BOSTON","MA","02120","","3640645","Current","Active","26-JUL-25","27-JAN-26","31-MAR-27","BK3640645","","A FIRM, LLC","1074088"',
  '"2501 Real Estate Broker or Sales","OTHER, PERSON","","SL Sales Associate","","","","","","","","3640646","Current","Active","","","","SL3640646","","",""',
  '"2501 Real Estate Broker or Sales","EXAMPLE, JANE","","SL Sales Associate","","","","","","","","7654321","Current","Active","","","","SL7654321","","",""'
].join("\r\n") + "\r\n";

function fakeFetch() {
  return Promise.resolve(new Response(csv, { status: 200 }));
}

async function run(s, q, loadLicenses) {
  const matched = matchCandidates([q], [s]);
  return recoverLicenseExceptions(matched, [q], [s], loadLicenses ? { loadLicenses } : {});
}

test("tidies case, spaces, dashes, leading # and letter O for zero", () => {
  assert.equal(tidyLicense(" bk\u2013364O645 "), "BK3640645");
  assert.equal(tidyLicense("#sl 0012345"), "SL0012345");
  assert.equal(tidyLicense("364O645"), "3640645");
  assert.equal(digitsOnlyLicense("3640645"), "3640645");
  assert.equal(digitsOnlyLicense("BK"), null);
});

test("loads only wanted rows from the DBPR extract", async () => {
  const index = await loadDbprLicenses(new Set(["3640645"]), { fetchImpl: fakeFetch });
  assert.equal(index.size, 1);
  assert.equal(index.get("3640645")[0].license, "BK3640645");
  assert.equal(index.get("3640645")[0].lastName, "EXAMPLE");
  assert.equal(index.get("3640645")[0].firstName, "JANE");
});

test("recovers a digits-only broker license when DBPR confirms the name", async () => {
  const s = survey({ license: "3640645" });
  const result = await run(s, quiz(), (wanted) => loadDbprLicenses(wanted, { fetchImpl: fakeFetch }));
  assert.equal(result.matches.length, 1);
  assert.equal(result.matches[0].license.full, "BK3640645");
  assert.equal(result.exceptions.length, 0);
  assert.equal(result.stats.recoveredByDbprLookup, 1);
});

test("does not recover when the DBPR name differs", async () => {
  const s = survey({ license: "3640645", last: "Different" });
  const result = await run(s, quiz(), (wanted) => loadDbprLicenses(wanted, { fetchImpl: fakeFetch }));
  assert.equal(result.matches.length, 0);
  assert.equal(result.exceptions.length, 1);
});

test("does not recover a sales license for broker post-licensing", async () => {
  const s = survey({ license: "7654321" });
  const result = await run(s, quiz(), (wanted) => loadDbprLicenses(wanted, { fetchImpl: fakeFetch }));
  assert.equal(result.matches.length, 0);
  assert.equal(result.exceptions.length, 1);
});

test("leaves the exception alone when the DBPR file cannot be read", async () => {
  const s = survey({ license: "3640645" });
  const result = await run(s, quiz(), async () => { throw new Error("offline"); });
  assert.equal(result.exceptions.length, 1);
  assert.equal(result.stats.lookupFailed, true);
});

test("recovers a letter-O typo without any lookup", async () => {
  const s = survey({ license: "BK364O645" });
  let called = false;
  const result = await run(s, quiz(), async () => { called = true; return new Map(); });
  assert.equal(called, false);
  assert.equal(result.matches[0].license.full, "BK3640645");
});

test("prefix-only answers such as BK stay exceptions", async () => {
  const s = survey({ license: "BK" });
  const result = await run(s, quiz(), async () => new Map());
  assert.equal(result.matches.length, 0);
  assert.equal(result.exceptions.length, 1);
});

test("confirmDigitsOnly rejects ambiguous digits", () => {
  const index = new Map([["1", [{ license: "SL1", prefix: "SL" }, { license: "BK1", prefix: "BK" }]]]);
  assert.equal(confirmDigitsOnly({ digits: "1", firstName: "A", lastName: "B", dbprCourseNumber: "0028050" }, index).ok, false);
});
