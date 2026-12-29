import { buildCandidate } from "./records.js";
import {
  digitsOnlyLicense,
  loadDbprLicenses,
  tidyLicense,
  confirmedByEarlierRecovery,
  unresolvedAccountNames
} from "./license-recovery.js";

export { unresolvedAccountNames };

// Safe recovery when the NAME a student typed in the license-information survey
// is invalid (unsupported characters such as a comma, missing, too long).
// Only in that case, the bot reads the first and last name on the student's
// Thinkific account (existing Thinkific token, read-only REST lookup by email)
// and accepts those names only when DBPR's public real-estate license file shows
// exactly one license for the license number the student supplied AND that
// license belongs to the Thinkific first and last name. Anything else stays an
// exception for Daniel to review, exactly as before. Correctly entered names
// never reach this code, so they cause no new lookups.

export const NAME_ERRORS = Object.freeze([
  "First name contains unsupported characters.",
  "Last name contains unsupported characters.",
  "First name is missing or too long.",
  "Last name is missing or too long."
]);

const THINKIFIC_REST = "https://api.thinkific.com/api/public/v1";

const COURSE_PREFIXES = Object.freeze({
  "0031262": new Set(["BK", "BL"]),
  "0025288": new Set(["SL"]),
  "0028050": new Set(["SL", "BK", "BL"])
});

function cleanText(value) {
  return String(value ?? "")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/\s+/g, " ")
    .trim();
}

function nameKey(value) {
  return cleanText(value)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(/[^A-Z]/g, "");
}

function firstNameKey(value) {
  // DBPR stores "LAST, FIRST MIDDLE"; compare the first given name only.
  return nameKey(cleanText(value).split(/\s+/)[0] ?? "");
}

export function isNameError(reason) {
  return NAME_ERRORS.includes(String(reason ?? ""));
}

// Same rule as the strict validator in records.js.
function validName(value) {
  const normalized = cleanText(value);
  if (!normalized || normalized.length > 45) return null;
  if (!/^[\p{L}][\p{L}' .-]*$/u.test(normalized)) return null;
  return normalized;
}

// Read-only lookup of one Thinkific user by email. Returns
// { firstName, lastName } or null when not found, ambiguous, or unreadable.
export async function lookupThinkificAccountName(email, token, { fetchImpl = fetch } = {}) {
  const wanted = cleanText(email).toLowerCase();
  if (!wanted || !wanted.includes("@") || !token) return null;
  const url = THINKIFIC_REST + "/users?query%5Bemail%5D=" + encodeURIComponent(wanted) + "&limit=25";
  for (let attempt = 0; attempt < 3; attempt += 1) {
    let response;
    try {
      response = await fetchImpl(url, {
        method: "GET",
        headers: { authorization: "Bearer " + token, accept: "application/json" },
        signal: AbortSignal.timeout(30_000)
      });
    } catch {
      if (attempt === 2) return null;
      await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
      continue;
    }
    if ([401, 408, 429, 500, 502, 503, 504].includes(response.status) && attempt < 2) {
      await new Promise((r) => setTimeout(r, 2000 * 2 ** attempt));
      continue;
    }
    if (!response.ok) return null;
    let data;
    try { data = await response.json(); } catch { return null; }
    if (!Array.isArray(data?.items)) return null;
    const users = data.items.filter((u) => cleanText(u?.email).toLowerCase() === wanted);
    if (users.length !== 1) return null;
    const firstName = validName(users[0].first_name);
    const lastName = validName(users[0].last_name);
    if (!firstName || !lastName) return null;
    return { firstName, lastName };
  }
  return null;
}

// Confirms the supplied license belongs to exactly one DBPR license whose name
// matches the Thinkific account name.
export function confirmAccountName({ licenseValue, firstName, lastName, dbprCourseNumber }, index) {
  const tidy = tidyLicense(licenseValue);
  const full = tidy.match(/^(SL|BK|BL)(\d{1,10})$/);
  let row;
  if (full) {
    const digits = full[2].replace(/^0+/, "") || "0";
    const rows = (index.get(digits) ?? []).filter((r) =>
      r.prefix === full[1] && (r.license.slice(2).replace(/^0+/, "") || "0") === digits);
    if (rows.length !== 1) return { ok: false, reason: rows.length ? "license matches more than one DBPR license" : "license not found in DBPR file" };
    row = rows[0];
  } else {
    const digits = digitsOnlyLicense(licenseValue);
    if (!digits) return { ok: false, reason: "license format cannot be checked" };
    const rows = index.get(digits) ?? [];
    if (rows.length !== 1) return { ok: false, reason: rows.length ? "digits match more than one DBPR license" : "digits not found in DBPR file" };
    row = rows[0];
  }
  if (row.lastName !== nameKey(lastName) || row.firstName !== firstNameKey(firstName)) {
    return { ok: false, reason: "DBPR name does not match the Thinkific account name" };
  }
  const allowed = COURSE_PREFIXES[String(dbprCourseNumber)];
  if (!allowed || !allowed.has(row.prefix)) return { ok: false, reason: "license type does not fit this course" };
  return { ok: true, license: row.license };
}

function sameUser(a, b) {
  const aid = String(a.user?.gid ?? "");
  const bid = String(b.user?.gid ?? "");
  if (aid && bid) return aid === bid;
  return String(a.user?.email ?? "").toLowerCase() === String(b.user?.email ?? "").toLowerCase();
}

function fieldOf(prompt) {
  const p = cleanText(prompt).toLowerCase().replace(/[\s\u200B-\u200D\uFEFF]/g, "");
  if (p.includes("firstname")) return "firstName";
  if (p.includes("lastname")) return "lastName";
  if (/license(?:number|#)/.test(p)) return "license";
  return null;
}

function surveyAnswers(survey) {
  const values = {};
  for (const answer of survey?.userAnswers?.nodes ?? []) {
    const field = fieldOf(answer.question?.prompt);
    if (field) values[field] = answer.textResponse;
  }
  return values;
}

function latestSurvey(quiz, surveys, maxGapDays = 30) {
  const quizTime = new Date(quiz.completedAt).getTime();
  return surveys
    .filter((s) => sameUser(quiz, s))
    .filter((s) => String(s.course?.id ?? "") === String(quiz.courseId ?? ""))
    .filter((s) => {
      const t = new Date(s.completedAt).getTime();
      return t <= quizTime && quizTime - t <= maxGapDays * 24 * 60 * 60 * 1000;
    })
    .sort((a, b) => new Date(b.completedAt) - new Date(a.completedAt))[0] ?? null;
}

function withAnswers(survey, replacements) {
  const nodes = (survey.userAnswers?.nodes ?? []).map((answer) => {
    const field = fieldOf(answer.question?.prompt);
    return field && Object.hasOwn(replacements, field) ? { ...answer, textResponse: replacements[field] } : answer;
  });
  return { ...survey, userAnswers: { ...(survey.userAnswers ?? {}), nodes } };
}

function licenseDigits(value) {
  const tidy = tidyLicense(value);
  const full = tidy.match(/^(SL|BK|BL)(\d{1,10})$/);
  if (full) return full[2].replace(/^0+/, "") || "0";
  return digitsOnlyLicense(value);
}

// Takes the output of recoverLicenseExceptions. Returns new matches/exceptions
// plus redacted counts.
export async function recoverNameExceptions({ matches, exceptions }, quizzes, surveys, options = {}) {
  const stats = { checked: 0, recovered: 0, accountLookupFailed: 0, licenseFileFailed: false };
  const targets = exceptions.filter((e) => isNameError(e.reason));
  stats.checked = targets.length;
  if (!targets.length) return { matches, exceptions, stats };

  const quizById = new Map(quizzes.map((q) => [String(q.id), q]));
  const lookup = options.lookupAccountName ??
    ((email) => lookupThinkificAccountName(email, options.thinkificToken ?? process.env.THINKIFIC_API_TOKEN));

  const plans = [];
  for (const exception of targets) {
    const quiz = quizById.get(String(exception.quizSubmissionId));
    const survey = quiz ? latestSurvey(quiz, surveys) : null;
    if (!quiz || !survey) continue;
    const email = cleanText(quiz.user?.email || survey.user?.email).toLowerCase();
    let account = null;
    try { account = await lookup(email); } catch { account = null; }
    if (!account) { stats.accountLookupFailed += 1; continue; }
    unresolvedAccountNames.set(exception, account);
    plans.push({ exception, quiz, survey, answers: surveyAnswers(survey), account });
  }
  if (!plans.length) return { matches, exceptions, stats };

  const wanted = new Set(plans.map((p) => licenseDigits(p.answers.license)).filter(Boolean));
  let index = null;
  if (wanted.size) {
    try {
      index = await (options.loadLicenses ?? loadDbprLicenses)(wanted);
    } catch {
      stats.licenseFileFailed = true;
    }
  }
  if (!index) return { matches, exceptions, stats };

  const recovered = new Map();
  for (const plan of plans) {
    const result = confirmAccountName({
      licenseValue: plan.answers.license,
      firstName: plan.account.firstName,
      lastName: plan.account.lastName,
      dbprCourseNumber: plan.exception.adminDetails?.dbprCourseNumber
    }, index);
    if (!result.ok) continue;
    const fixed = withAnswers(plan.survey, {
      firstName: plan.account.firstName,
      lastName: plan.account.lastName,
      license: result.license
    });
    try {
      const candidate = buildCandidate(plan.quiz, fixed);
      recovered.set(plan.exception, candidate);
      confirmedByEarlierRecovery.add(candidate);
      stats.recovered += 1;
    } catch {
      // Blocked test license or student: stays an exception.
    }
  }
  return {
    matches: [...matches, ...recovered.values()],
    exceptions: exceptions.filter((e) => !recovered.has(e)),
    stats
  };
}
