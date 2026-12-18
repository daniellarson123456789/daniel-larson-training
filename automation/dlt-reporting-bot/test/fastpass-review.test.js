import test from "node:test";
import assert from "node:assert/strict";
import { runFastPassReview, resolveReviewCourses, reviewEmailKey, markReviewEmail, reviewSendingEnabled, thinkificRestClient } from "../src/fastpass-review.js";
import { pruneLedger } from "../src/ledger.js";
import { fastPassReviewMessage } from "../src/email.js";

const secret = "synthetic-test-key-only";
const env = { LEDGER_HMAC_KEY: secret, FASTPASS_REVIEW_ENABLED: "true" };
const now = new Date("2026-12-20T12:00:00Z");
const COURSES = [
  { id: 111, name: "FastPass", slug: "FASTPASS" },
  { id: 222, name: "BROKER FastPass", slug: "brokerfastpass" },
  { id: 333, name: "COURSE 1 Exam PASS", slug: "course1exampass" },
  { id: 444, name: "BROKER FastPass (Uncertified)", slug: "copy-of-broker-fastpass" }
];
const enr = (o) => ({ id: Math.floor(Math.random() * 1e9), user_id: 1, user_email: "a@example.invalid", course_id: 111, completed: true, completed_at: "2026-12-12T15:00:00Z", is_free_trial: false, ...o });

function fakeApi({ courses = COURSES, byCourse = {}, byUser = {} } = {}) {
  const calls = [];
  const request = async (route) => {
    calls.push(route);
    const url = new URL("https://x" + route);
    const page = Number(url.searchParams.get("page") || 1);
    const one = (items) => ({ items: page === 1 ? items : [], meta: { pagination: { next_page: null } } });
    if (url.pathname === "/courses") return one(courses);
    if (url.pathname === "/enrollments") {
      const c = url.searchParams.get("query[course_id]");
      if (c) return one(byCourse[c] ?? []);
      return one(byUser[url.searchParams.get("query[user_id]")] ?? []);
    }
    if (url.pathname.startsWith("/users/")) return { first_name: "Pat" };
    throw new Error("unexpected route");
  };
  return { request, calls };
}

async function run({ api, ledger = { version: 1, processed: {}, notifiedExceptions: {} }, mode = "LIVE", environment = env, sendImpl } = {}) {
  const sent = [];
  let saves = 0;
  const report = await runFastPassReview({
    ledger, env: environment, mode, request: api.request, now, log: () => {},
    send: sendImpl ?? (async (s) => { sent.push(s); }),
    save: async () => { saves += 1; }
  });
  return { report, sent, saves, ledger };
}

test("resolves only the Sales FastPass and BROKER FastPass courses by slug and name", async () => {
  const courses = await resolveReviewCourses(fakeApi().request);
  assert.deepEqual(courses.map((c) => [c.id, c.slug]), [["111", "FASTPASS"], ["222", "brokerfastpass"]]);
});

test("course resolution fails closed on a missing, duplicate or renamed course", async () => {
  for (const courses of [
    COURSES.filter((c) => c.id !== 222),
    [...COURSES, { id: 555, name: "FastPass", slug: "fastpass" }],
    COURSES.map((c) => (c.id === 111 ? { ...c, name: "FastPass Exam Prep" } : c))
  ]) await assert.rejects(resolveReviewCourses(fakeApi({ courses }).request));
});

test("only completions on or after the Dec 11 start date are emailed", async () => {
  const api = fakeApi({ byCourse: { 111: [
    enr({ user_id: 1, user_email: "old@example.invalid", completed_at: "2026-12-11T04:59:59Z" }),
    enr({ user_id: 2, user_email: "older@example.invalid", completed_at: "2024-03-01T12:00:00Z" }),
    enr({ user_id: 3, user_email: "new@example.invalid", completed_at: "2026-12-11T05:00:00Z" })
  ] } });
  const { report, sent } = await run({ api });
  assert.equal(report.ignoredBeforeStart, 2);
  assert.deepEqual(sent.map((s) => s.studentEmail), ["new@example.invalid"]);
  assert.equal(sent[0].firstName, "Pat");
});

test("only the two FastPass courses are queried; other course rows and trials are ignored", async () => {
  const api = fakeApi({ byCourse: { 111: [enr({ course_id: 333 }), enr({ user_id: 9, user_email: "t@example.invalid", is_free_trial: true })], 333: [enr({ course_id: 333 })] } });
  const { report, sent } = await run({ api });
  assert.equal(sent.length, 0);
  assert.equal(report.ignoredOtherCourse, 1);
  assert.equal(report.ignoredTrialOrInvalid, 1);
  const courseQueries = api.calls.filter((c) => c.includes("course_id")).map((c) => new URL("https://x" + c).searchParams.get("query[course_id]"));
  assert.deepEqual([...new Set(courseQueries)], ["111", "222"]);
});

test("one email per student ever: same student in both courses, reruns and ledger history", async () => {
  const api = fakeApi({ byCourse: {
    111: [enr({ user_id: 5, user_email: "Both@Example.invalid" })],
    222: [enr({ user_id: 5, user_email: "both@example.invalid", course_id: 222 })]
  } });
  const first = await run({ api });
  assert.equal(first.sent.length, 1);
  assert.equal(first.report.skippedDuplicateInRun, 1);
  const second = await run({ api, ledger: first.ledger });
  assert.equal(second.sent.length, 0);
  assert.equal(second.report.alreadySent, 1);
  assert.equal(JSON.stringify(first.ledger).includes("example.invalid"), false);
});

test("the ledger entry is saved before sending, so a failed send is never retried", async () => {
  const api = fakeApi({ byCourse: { 111: [enr({})] } });
  const ledger = { version: 1, processed: {}, notifiedExceptions: {} };
  let savesAtSend = -1; let saveCount = 0;
  const report = await runFastPassReview({ ledger, env, mode: "LIVE", request: api.request, now, log: () => {},
    save: async () => { saveCount += 1; },
    send: async () => { savesAtSend = saveCount; assert.ok(ledger.reviewEmails[reviewEmailKey("a@example.invalid", secret)]); throw new Error("smtp down"); } });
  assert.equal(savesAtSend, 1);
  assert.equal(report.sendFailures, 1);
  const again = await run({ api, ledger });
  assert.equal(again.sent.length, 0);
});

test("students who already got the CE/Post review email are skipped", async () => {
  const ledger = { version: 1, processed: {}, notifiedExceptions: {} };
  markReviewEmail(ledger, "dbpr@example.invalid", secret, "dbpr-confirmation");
  const api = fakeApi({
    byCourse: { 111: [enr({ user_id: 7, user_email: "dbpr@example.invalid" }), enr({ user_id: 8, user_email: "post@example.invalid" })] },
    byUser: { 8: [{ course_id: 2436300, completed: true, completed_at: "2025-01-01T00:00:00Z" }] }
  });
  const { report, sent } = await run({ api, ledger });
  assert.equal(sent.length, 0);
  assert.equal(report.alreadySent, 1);
  assert.equal(report.skippedPriorBotReviewEmail, 1);
});

test("switch off or a dry run never sends or writes, and only counts are logged", async () => {
  const api = fakeApi({ byCourse: { 111: [enr({})], 222: [enr({ user_id: 2, user_email: "b@example.invalid", course_id: 222, completed_at: "2026-11-01T00:00:00Z" })] } });
  for (const [environment, mode] of [[{ LEDGER_HMAC_KEY: secret }, "LIVE"], [{ ...env, FASTPASS_REVIEW_ENABLED: "TRUE" }, "LIVE"], [env, "DRY_RUN"]]) {
    const logs = [];
    const ledger = { version: 1, processed: {}, notifiedExceptions: {} };
    let sends = 0, saves = 0;
    const report = await runFastPassReview({ ledger, env: environment, mode, request: api.request, now, log: (l) => logs.push(l),
      send: async () => { sends += 1; }, save: async () => { saves += 1; } });
    assert.equal(report.mode, "DRY_RUN");
    assert.equal(report.wouldEmail, 1);
    assert.equal(report.ignoredBeforeStart, 1);
    assert.equal(sends + saves, 0);
    assert.equal(ledger.reviewEmails, undefined);
    assert.equal(logs.join("").includes("example.invalid"), false);
    assert.equal(logs.join("").includes("Pat"), false);
  }
  assert.equal(reviewSendingEnabled({}, "LIVE"), false);
  assert.equal(reviewSendingEnabled({ FASTPASS_REVIEW_ENABLED: "true" }, "LIVE"), true);
});

test("review history is never pruned", () => {
  const ledger = { version: 1, processed: {}, notifiedExceptions: {}, reviewEmails: { k: { at: "2020-01-01T00:00:00Z", source: "fastpass" } } };
  pruneLedger(ledger, 1);
  assert.ok(ledger.reviewEmails.k);
});

test("REST client fails closed on HTTP errors without exposing the response", async () => {
  let calls = 0;
  const request = thinkificRestClient("synthetic-token", {
    fetchImpl: async () => {
      calls += 1;
      return { ok: false, status: 401, json: async () => ({ error: "secret detail" }) };
    },
    wait: async () => {}
  });
  await assert.rejects(request("/courses"), (e) => e.code === "thinkific_http_401" && !e.message.includes("secret"));
  assert.equal(calls, 4);
});

test("REST client retries one unauthorized response and does not retry a permanent rejection", async () => {
  let calls = 0;
  const recover = thinkificRestClient("synthetic-token", {
    wait: async () => {},
    fetchImpl: async () => {
      calls += 1;
      if (calls === 1) return { ok: false, status: 401, json: async () => ({ error: "secret detail" }) };
      return { ok: true, status: 200, json: async () => ({ items: [] }) };
    }
  });
  assert.deepEqual(await recover("/courses"), { items: [] });
  assert.equal(calls, 2);

  calls = 0;
  const permanent = thinkificRestClient("synthetic-token", {
    wait: async () => { throw new Error("permanent errors are not retried"); },
    fetchImpl: async () => {
      calls += 1;
      return { ok: false, status: 400, json: async () => ({ error: "secret detail" }) };
    }
  });
  await assert.rejects(permanent("/courses"), (error) => error.code === "thinkific_http_400" && !error.message.includes("secret"));
  assert.equal(calls, 1);
});

test("FastPass review email copy, sender and links", () => {
  const m = fastPassReviewMessage({ firstName: "Pat", studentEmail: "a@example.invalid" }, "sender@example.invalid");
  assert.equal(m.from, "Real Estate FastPass <sender@example.invalid>");
  assert.equal(m.subject, "Congratulations on completing your FastPass course");
  assert.match(m.text, /^Hello Pat,/);
  assert.match(m.text, /with Pearson \(formerly Pearson VUE\) at https:\/\/www\.pearsonvue\.com\/us\/en\/fl\/realestate\.html/);
  assert.match(m.text, /MyFloridaLicense\.com \(https:\/\/www\.myfloridalicense\.com\/CheckListDetail\.asp\?SID=&XACT_DEFN_ID=744&clientCode=2501&xactCode=1010\)/);
  assert.doesNotMatch(m.text, /wish you the best/);
  assert.doesNotMatch(m.text + m.html, /honest/i);
  assert.match(m.text, /https:\/\/www\.trustpilot\.com\/evaluate\/daniellarsontraining\.com/);
  assert.doesNotMatch(m.text + m.html, /facebook/i);
  assert.doesNotMatch(m.text, /reported to Florida DBPR/i);
  // The share line may say "get their new recruits licensed fast"; no other "licensed" wording.
  assert.doesNotMatch(m.text.replace("get their new recruits licensed fast", ""), /licensed/i);
  assert.match(fastPassReviewMessage({ firstName: "", studentEmail: "a@example.invalid" }, "s@x.invalid").text, /^Hello,/);
});

test("broker completers get the broker application link; sales and default get the sales link", async () => {
  const { NEXT_STEP_LINKS } = await import("../src/email.js");
  const broker = fastPassReviewMessage({ firstName: "Pat", studentEmail: "a@example.invalid", track: "broker" }, "s@x.invalid");
  const sales = fastPassReviewMessage({ firstName: "Pat", studentEmail: "a@example.invalid", track: "sales" }, "s@x.invalid");
  assert.ok(broker.text.includes(NEXT_STEP_LINKS.broker) && !broker.text.includes(NEXT_STEP_LINKS.sales));
  assert.ok(sales.text.includes(NEXT_STEP_LINKS.sales) && !sales.text.includes(NEXT_STEP_LINKS.broker));
  for (const url of Object.values(NEXT_STEP_LINKS)) {
    const m = url === NEXT_STEP_LINKS.broker ? broker : sales;
    const e = url.replaceAll("&", "&amp;");
    assert.ok(m.html.includes(`<a href="${e}">${e}</a>`), "linked in full: " + url);
  }
});

test("the step passes the completed course track to the email", async () => {
  const api = fakeApi({ byCourse: {
    111: [enr({ user_id: 1, user_email: "s@example.invalid" }), enr({ user_id: 3, user_email: "both@example.invalid" })],
    222: [enr({ user_id: 2, user_email: "b@example.invalid", course_id: 222 }), enr({ user_id: 3, user_email: "both@example.invalid", course_id: 222 })]
  } });
  const { sent } = await run({ api });
  const tracks = Object.fromEntries(sent.map((s) => [s.studentEmail, s.track]));
  assert.deepEqual(tracks, { "s@example.invalid": "sales", "b@example.invalid": "broker", "both@example.invalid": "broker" });
});

test("the CE/Post confirmation email no longer says honest", async () => {
  const src = await (await import("node:fs/promises")).readFile(new URL("../src/email.js", import.meta.url), "utf8");
  assert.doesNotMatch(src, /honest/i);
});

const REVIEW_LINK_LINE = "Leave a review: https://www.trustpilot.com/evaluate/daniellarsontraining.com";
const FASTPASS_SHARE_ASK = "When you pass your state exam, reply to this email and let us know. We love hearing it, and it helps future students see the course works.";
const FASTPASS_SHARE = "Then let your broker know we can get their new recruits licensed fast and ready to pass the state exam: https://realestatefastpass.com/";
const SHARE_BY_COURSE = {
  "2436207": ["Know an agent who needs their 14 hours done fast and with an easy-to-pass exam? Here's the link: https://realestatefastpass.com/14ce/", "https://realestatefastpass.com/14ce/"],
  "2436300": ["Know a new agent who still needs their post-licensing done fast, and with an easy-to-pass exam? Here's the link: https://realestatefastpass.com/post-licensing/", "https://realestatefastpass.com/post-licensing/"],
  "3313434": ["Know a broker who needs their post-licensing done fast, and with an easy-to-pass final exam? Here's the link: https://realestatefastpass.com/post-licensing/", "https://realestatefastpass.com/post-licensing/"]
};

function assertShareBlock(message, line, url) {
  const block = REVIEW_LINK_LINE + "\n\n" + line + "\n\nThank you for coming our way,";
  assert.ok(message.text.includes(block), "share line sits between the Trustpilot link and the sign-off");
  assert.ok(message.html.includes("<p>" + line.replaceAll("'", "&#39;").replace(url, '<a href="' + url + '">' + url + "</a>") + "</p>"), "share link is clickable in HTML: " + url);
  assert.doesNotMatch(message.html, /<a [^>]*><a /, "links are not nested");
  assert.doesNotMatch(message.text + message.html, /facebook|cheapestfloridarealestatecourse|!/i);
}

test("FastPass review email asks graduates to share the main-site link with their broker", () => {
  for (const track of ["sales", "broker", undefined]) {
    const m = fastPassReviewMessage({ firstName: "Pat", studentEmail: "a@example.invalid", track }, "sender@example.invalid");
    const url = "https://realestatefastpass.com/";
    assert.ok(m.html.includes("<p>" + FASTPASS_SHARE.replace(url, '<a href="' + url + '">' + url + "</a>") + "</p>"), "share link is clickable in HTML");
    assert.doesNotMatch(m.html, /<a [^>]*><a /, "links are not nested");
    assert.doesNotMatch(m.text + m.html, /facebook|cheapestfloridarealestatecourse|!/i);
    assert.ok(m.text.includes(REVIEW_LINK_LINE + "\n\n" + FASTPASS_SHARE_ASK + "\n\n" + FASTPASS_SHARE + "\n\nThank you for coming our way,"), "both share paragraphs sit between the Trustpilot link and the sign-off");
    assert.ok(m.html.includes("<p>" + FASTPASS_SHARE_ASK + "</p>"), "exam-pass request is its own paragraph");
    assert.equal(m.replyTo, "sender@example.invalid", "replies go back to the sending address");
  }
});

test("CE/Post confirmation email asks students to forward the link for the course they finished", async () => {
  const { sendStudentConfirmation } = await import("../src/email.js");
  const nodemailer = (await import("nodemailer")).default;
  const original = nodemailer.createTransport;
  const captured = [];
  nodemailer.createTransport = () => ({ sendMail: async (message) => { captured.push(message); } });
  try {
    for (const thinkificCourseId of Object.keys(SHARE_BY_COURSE)) {
      await sendStudentConfirmation(
        { thinkificCourseId, firstName: "Pat", completedAt: "2026-12-17T15:00:00Z", license: { full: "SL0000000" }, studentEmail: "a@example.invalid" },
        { SMTP_USER: "sender@example.invalid", SMTP_APP_PASSWORD: "not-a-real-password" }
      );
    }
  } finally {
    nodemailer.createTransport = original;
  }
  assert.equal(captured.length, 3);
  Object.values(SHARE_BY_COURSE).forEach(([line, url], i) => {
    assertShareBlock(captured[i], line, url);
    assert.equal(captured[i].text.split("Here's the link:").length, 2, "one share line per email");
  });
});
