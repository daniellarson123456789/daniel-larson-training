import { createHmac } from "node:crypto";
import { COURSE_MAP, FASTPASS_REVIEW } from "./config.js";

// FastPass licensing review request.
// Sends one review email per student, ever, after the student completes the
// Sales FastPass or BROKER FastPass certification course on or after the start
// date. Logs contain counts only: never names, emails or Thinkific user IDs.

const REST = "https://api.thinkific.com/api/public/v1";
const PAGE_LIMIT = 250;
const MAX_PAGES = 40;

class ReviewStepError extends Error {
  constructor(code) { super(code); this.code = code; }
}
const stop = (code) => { throw new ReviewStepError(code); };

export const normalizeEmail = (value) => (typeof value === "string" ? value.trim().toLowerCase() : "");
const compactName = (value) => String(value ?? "").toLowerCase().replace(/[^a-z]/g, "");

export function reviewSendingEnabled(env, mode) {
  return env[FASTPASS_REVIEW.enableVariable] === "true" && mode === "LIVE";
}

export function reviewEmailKey(email, secret) {
  if (!secret) throw new Error("LEDGER_HMAC_KEY is required.");
  const normalized = normalizeEmail(email);
  if (!normalized) stop("review_key_without_email");
  return createHmac("sha256", secret).update(JSON.stringify(["student-review-email", normalized])).digest("hex");
}

// Never pruned: this map is the only thing preventing a second review email.
export function reviewEmailSent(ledger, email, secret) {
  return Boolean(ledger.reviewEmails?.[reviewEmailKey(email, secret)]);
}

export function markReviewEmail(ledger, email, secret, source) {
  ledger.reviewEmails ??= {};
  const key = reviewEmailKey(email, secret);
  if (!ledger.reviewEmails[key]) ledger.reviewEmails[key] = { at: new Date().toISOString(), source };
}

export function thinkificRestClient(token, { fetchImpl = globalThis.fetch, wait = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  if (!token) stop("thinkific_token_missing");
  return async function request(route) {
    if (!route.startsWith("/") || route.startsWith("//")) stop("route_guard");
    for (let attempt = 0; attempt < 4; attempt += 1) {
      let response;
      try {
        response = await fetchImpl(REST + route, {
          method: "GET",
          headers: { authorization: "Bearer " + token, accept: "application/json" },
          signal: AbortSignal.timeout(30_000)
        });
      } catch {
        if (attempt === 3) stop("thinkific_connection_failed");
        await wait(1000 * 2 ** attempt);
        continue;
      }
      if ([401, 408, 429, 500, 502, 503, 504].includes(response.status) && attempt < 3) {
        await wait(Math.min(65_000, 2000 * 2 ** attempt));
        continue;
      }
      if (!response.ok) stop("thinkific_http_" + response.status);
      try { return await response.json(); } catch { stop("thinkific_invalid_json"); }
    }
    stop("thinkific_retry_exhausted");
  };
}

async function allPages(request, route) {
  const items = [];
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const sep = route.includes("?") ? "&" : "?";
    const data = await request(route + sep + "limit=" + PAGE_LIMIT + "&page=" + page);
    if (!Array.isArray(data?.items)) stop("thinkific_items_missing");
    items.push(...data.items);
    const next = data.meta?.pagination?.next_page;
    if (!next) return items;
    if (next !== page + 1 || !data.items.length) stop("thinkific_pagination_invalid");
  }
  stop("thinkific_too_many_pages");
}

// Resolve each target course by exact slug AND exact name; anything else fails closed.
export async function resolveReviewCourses(request) {
  const courses = await allPages(request, "/courses");
  return FASTPASS_REVIEW.courses.map((target) => {
    const found = courses.filter((course) => String(course?.slug ?? "").toLowerCase() === target.slug);
    if (found.length !== 1) stop("course_slug_not_unique_" + target.slug);
    const course = found[0];
    if (compactName(course.name) !== target.compactName) stop("course_name_mismatch_" + target.slug);
    if (!/^[1-9]\d*$/.test(String(course.id))) stop("course_id_invalid_" + target.slug);
    return { id: String(course.id), name: String(course.name), slug: String(course.slug), label: target.label };
  });
}

function priorBotCourse(enrollment) {
  return Boolean(COURSE_MAP[String(enrollment?.course_id)]) && (enrollment.completed === true || Boolean(enrollment.completed_at));
}

function cleanFirstName(value) {
  const name = String(value ?? "").replace(/\s+/g, " ").trim();
  return name && name.length <= 45 && /^[\p{L}][\p{L}' .-]*$/u.test(name) ? name : "";
}

export async function runFastPassReview({ ledger, env, mode, request, send, save, now = new Date(), log = console.log }) {
  const secret = env.LEDGER_HMAC_KEY;
  if (!secret) stop("ledger_key_missing");
  const sending = reviewSendingEnabled(env, mode);
  const startAt = Date.parse(FASTPASS_REVIEW.startAt);
  const courses = await resolveReviewCourses(request);
  const report = {
    mode: sending ? "LIVE" : "DRY_RUN",
    startAt: FASTPASS_REVIEW.startAt,
    courses: courses.map(({ id, name, slug }) => ({ id, name, slug })),
    completedEnrollments: 0, ignoredBeforeStart: 0, ignoredTrialOrInvalid: 0, ignoredOtherCourse: 0,
    eligibleStudents: 0, alreadySent: 0, skippedPriorBotReviewEmail: 0, skippedDuplicateInRun: 0,
    wouldEmail: 0, sent: 0, sendFailures: 0
  };

  const eligible = new Map();
  for (const course of courses) {
    const rows = await allPages(request, "/enrollments?query%5Bcourse_id%5D=" + course.id + "&query%5Bcompleted%5D=true");
    for (const row of rows) {
      if (String(row?.course_id) !== course.id) { report.ignoredOtherCourse += 1; continue; }
      const completedAt = Date.parse(row?.completed_at ?? "");
      if (Number.isNaN(completedAt)) continue; // not completed
      report.completedEnrollments += 1;
      const email = normalizeEmail(row.user_email);
      if (row.is_free_trial === true || !email.includes("@") || !/^[1-9]\d*$/.test(String(row.user_id))) { report.ignoredTrialOrInvalid += 1; continue; }
      if (completedAt < startAt || completedAt > now.getTime() + 60_000) { report.ignoredBeforeStart += 1; continue; }
      const track = course.slug.toLowerCase() === "brokerfastpass" ? "broker" : "sales";
      const existing = eligible.get(email);
      if (existing) {
        report.skippedDuplicateInRun += 1;
        // Completed both: the broker next steps apply.
        if (track === "broker") existing.track = "broker";
        continue;
      }
      eligible.set(email, { email, userId: String(row.user_id), track });
    }
  }
  report.eligibleStudents = eligible.size;

  for (const student of eligible.values()) {
    if (reviewEmailSent(ledger, student.email, secret)) { report.alreadySent += 1; continue; }
    const others = await allPages(request, "/enrollments?query%5Buser_id%5D=" + student.userId);
    if (others.some(priorBotCourse)) { report.skippedPriorBotReviewEmail += 1; continue; }
    report.wouldEmail += 1;
    if (!sending) continue;

    let firstName = "";
    try { firstName = cleanFirstName((await request("/users/" + student.userId))?.first_name); } catch { firstName = ""; }
    // Record before sending: a crash or a failed send can never cause a second email.
    markReviewEmail(ledger, student.email, secret, "fastpass");
    await save();
    try {
      await send({ firstName, studentEmail: student.email, track: student.track });
      report.sent += 1;
    } catch {
      report.sendFailures += 1;
    }
  }
  log(JSON.stringify({ fastpassReview: report }));
  return report;
}
