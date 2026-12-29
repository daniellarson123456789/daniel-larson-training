import test from "node:test";
import assert from "node:assert/strict";
import { matchCandidates } from "../src/records.js";
import { recoverLicenseExceptions, loadDbprLicenses } from "../src/license-recovery.js";
import {
  confirmAccountName,
  isNameError,
  lookupThinkificAccountName,
  recoverNameExceptions
} from "../src/name-recovery.js";

function survey({ first = "Jane", last = "Example", license = "SL7654321", course = "2436207", email = "student@example.com" } = {}) {
  return {
    id: "survey-1",
    completedAt: "2026-12-29T12:00:00Z",
    course: { id: course, name: "course" },
    user: { gid: "student-1", email },
    userAnswers: { nodes: [
      { question: { prompt: "What is your real estate license number, including the SL, BK, or BL prefix?" }, textResponse: license },
      { question: { prompt: "What is your last name, exactly as shown on your Florida real estate license?" }, textResponse: last },
      { question: { prompt: "What is your first name, exactly as shown on your Florida real estate license?" }, textResponse: first }
    ] }
  };
}
function quiz({ course = "2436207", email = "student@example.com", id = "quiz-1" } = {}) {
  return { id, courseId: course, completedAt: "2026-12-29T13:00:00Z", passed: true, user: { gid: "student-1", email } };
}

const csv = [
  '"2501 Real Estate Broker or Sales","SQUILLACE, JESSE A","","SL Sales Associate","","","","JUPITER","FL","33458","Palm Beach","3245607","Current","Active","","","","SL3245607","","",""',
  '"2501 Real Estate Broker or Sales","EXAMPLE, JANE","","SL Sales Associate","","","","","","","","7654321","Current","Active","","","","SL7654321","","",""',
  '"2501 Real Estate Broker or Sales","OTHER, PERSON","","BK Broker","","","","","","","","3245608","Current","Active","","","","BK3245608","","",""',
  '"2501 Real Estate Broker or Sales","TWICE, SAM","","SL Sales Associate","","","","","","","","5550001","Current","Active","","","","SL5550001","","",""',
  '"2501 Real Estate Broker or Sales","TWICE, SAM B","","BK Broker","","","","","","","","5550001","Current","Active","","","","BK5550001","","",""'
].join("\r\n") + "\r\n";

const loadLicenses = (wanted) => loadDbprLicenses(wanted, { fetchImpl: () => Promise.resolve(new Response(csv, { status: 200 })) });

async function run(s, q, { account = { firstName: "Jesse", lastName: "Squillace" }, lookup, load = loadLicenses } = {}) {
  const calls = { lookups: 0, loads: 0 };
  const matched = matchCandidates([q], [s]);
  const licensed = await recoverLicenseExceptions(matched, [q], [s], { loadLicenses: load });
  const result = await recoverNameExceptions(licensed, [q], [s], {
    lookupAccountName: async (email) => { calls.lookups += 1; return lookup ? lookup(email) : account; },
    loadLicenses: async (wanted) => { calls.loads += 1; return load(wanted); }
  });
  return { ...result, calls, before: licensed };
}

test("recognizes only name validation errors", () => {
  assert.equal(isNameError("First name contains unsupported characters."), true);
  assert.equal(isNameError("Last name is missing or too long."), true);
  assert.equal(isNameError("License must begin with SL, BK, or BL and end in digits."), false);
});

test("Jesse: full name typed in both fields resolves to the Thinkific account name", async () => {
  const s = survey({ first: "SQUILLACE, JESSE A", last: "SQUILLACE, JESSE A", license: "SL3245607", email: "granpaaa@gmail.com" });
  const q = quiz({ email: "granpaaa@gmail.com", id: "514339757" });
  const r = await run(s, q);
  assert.equal(r.before.exceptions.length, 1);
  assert.equal(r.before.exceptions[0].reason, "First name contains unsupported characters.");
  assert.equal(r.matches.length, 1);
  assert.equal(r.exceptions.length, 0);
  assert.equal(r.matches[0].firstName, "Jesse");
  assert.equal(r.matches[0].lastName, "Squillace");
  assert.equal(r.matches[0].license.full, "SL3245607");
  assert.equal(r.matches[0].quizSubmissionId, "514339757");
});

test("a normal, correctly entered name is unchanged and causes no new lookups", async () => {
  const r = await run(survey({ license: "SL7654321" }), quiz());
  assert.equal(r.matches.length, 1);
  assert.equal(r.matches[0].firstName, "Jane");
  assert.equal(r.matches[0].lastName, "Example");
  assert.equal(r.calls.lookups, 0);
  assert.equal(r.calls.loads, 0);
  assert.equal(r.stats.checked, 0);
});

test("stays an exception when the DBPR name differs from the Thinkific account", async () => {
  const s = survey({ first: "SQUILLACE, JESSE A", last: "SQUILLACE, JESSE A", license: "SL3245607" });
  const r = await run(s, quiz(), { account: { firstName: "John", lastName: "Smith" } });
  assert.equal(r.matches.length, 0);
  assert.equal(r.exceptions.length, 1);
});

test("stays an exception when the Thinkific account cannot be read", async () => {
  const s = survey({ first: "SQUILLACE, JESSE A", last: "SQUILLACE, JESSE A", license: "SL3245607" });
  const r = await run(s, quiz(), { lookup: async () => null });
  assert.equal(r.matches.length, 0);
  assert.equal(r.exceptions.length, 1);
  assert.equal(r.stats.accountLookupFailed, 1);
});

test("stays an exception when the DBPR file cannot be read", async () => {
  const s = survey({ first: "SQUILLACE, JESSE A", last: "SQUILLACE, JESSE A", license: "SL3245607" });
  const r = await run(s, quiz(), { load: async () => { throw new Error("offline"); } });
  assert.equal(r.exceptions.length, 1);
  assert.equal(r.stats.licenseFileFailed, true);
});

test("stays an exception when the supplied license is not in the DBPR file", async () => {
  const s = survey({ first: "SQUILLACE, JESSE A", last: "SQUILLACE, JESSE A", license: "SL9999999" });
  const r = await run(s, quiz());
  assert.equal(r.exceptions.length, 1);
});

test("digits shared by two DBPR licenses are ambiguous and stay an exception", async () => {
  const s = survey({ first: "TWICE, SAM", last: "TWICE, SAM", license: "5550001" });
  const r = await run(s, quiz(), { account: { firstName: "Sam", lastName: "Twice" } });
  assert.equal(r.exceptions.length, 1);
});

test("a bad name plus digits-only license recovers both when DBPR confirms", async () => {
  const s = survey({ first: "SQUILLACE, JESSE A", last: "SQUILLACE, JESSE A", license: "3245607" });
  const r = await run(s, quiz());
  assert.equal(r.matches.length, 1);
  assert.equal(r.matches[0].license.full, "SL3245607");
});

test("a broker license is not accepted for sales post-licensing", async () => {
  const s = survey({ first: "OTHER, PERSON", last: "OTHER, PERSON", license: "BK3245608", course: "2436300" });
  const r = await run(s, quiz({ course: "2436300" }), { account: { firstName: "Person", lastName: "Other" } });
  assert.equal(r.exceptions.length, 1);
});

test("license-format exceptions are not touched by name recovery", async () => {
  const r = await run(survey({ license: "not a license" }), quiz());
  assert.equal(r.stats.checked, 0);
  assert.equal(r.calls.lookups, 0);
});

test("Thinkific lookup returns the single exact email match only", async () => {
  const ok = await lookupThinkificAccountName("granpaaa@gmail.com", "tok", {
    fetchImpl: async (url, init) => {
      assert.match(url, /query%5Bemail%5D=granpaaa%40gmail\.com/);
      assert.equal(init.headers.authorization, "Bearer tok");
      return new Response(JSON.stringify({ items: [
        { email: "other@example.com", first_name: "X", last_name: "Y" },
        { email: "Granpaaa@gmail.com", first_name: "Jesse", last_name: "Squillace" }
      ] }), { status: 200 });
    }
  });
  assert.deepEqual(ok, { firstName: "Jesse", lastName: "Squillace" });

  const none = await lookupThinkificAccountName("granpaaa@gmail.com", "tok", {
    fetchImpl: async () => new Response(JSON.stringify({ items: [] }), { status: 200 })
  });
  assert.equal(none, null);

  const bad = await lookupThinkificAccountName("granpaaa@gmail.com", "tok", {
    fetchImpl: async () => new Response(JSON.stringify({ items: [{ email: "granpaaa@gmail.com", first_name: "SQUILLACE, JESSE A", last_name: "SQUILLACE, JESSE A" }] }), { status: 200 })
  });
  assert.equal(bad, null);

  const err = await lookupThinkificAccountName("granpaaa@gmail.com", "tok", {
    fetchImpl: async () => new Response("nope", { status: 403 })
  });
  assert.equal(err, null);
});

test("confirmAccountName requires the exact supplied license", async () => {
  const index = await loadLicenses(new Set(["3245607"]));
  assert.equal(confirmAccountName({ licenseValue: "BK3245607", firstName: "Jesse", lastName: "Squillace", dbprCourseNumber: "0028050" }, index).ok, false);
  assert.equal(confirmAccountName({ licenseValue: "sl 3245607", firstName: "Jesse A", lastName: "Squillace", dbprCourseNumber: "0028050" }, index).ok, true);
});
