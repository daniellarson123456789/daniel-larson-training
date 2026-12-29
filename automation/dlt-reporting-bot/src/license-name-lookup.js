import { buildCandidate, surveyDiagnostics } from "./records.js";
import {
  COURSE_PREFIXES,
  confirmedByEarlierRecovery,
  unresolvedAccountNames,
  LICENSE_FORMAT_ERROR,
  digitsOnlyLicense,
  loadDbprLicenses,
  tidyLicense
} from "./license-recovery.js";
import { isNameError } from "./name-recovery.js";

// Last fallback, after prefix recovery and Thinkific name recovery. A license
// is pulled by name only when the supplied license is missing, malformed,
// absent from DBPR's public file, or belongs to a different name.
export const LICENSE_LOOKUP_FAILED =
  "Supplied license was not found in the DBPR file or belongs to a different name, and no single license could be found by the student's name.";

function cleanText(value) {
  return String(value ?? "")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/\s+/g, " ")
    .trim();
}

export function lookupPart(value) {
  return cleanText(value)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(/[^A-Z]/g, "");
}

export function personKey(firstName, lastName) {
  const first = lookupPart(cleanText(firstName).split(/\s+/)[0] ?? "");
  const last = lookupPart(lastName);
  return first && last ? last + "|" + first : null;
}

function middleOf(firstName) {
  return cleanText(firstName).split(/\s+/).slice(1).map(lookupPart).filter(Boolean)[0] ?? "";
}

function middleAgrees(a, b) {
  if (!a || !b) return false;
  if (a.length === 1 || b.length === 1) return a[0] === b[0];
  return a === b;
}

function suppliedLicense(value) {
  const tidy = tidyLicense(value);
  const full = tidy.match(/^(SL|BK|BL)(\d{1,10})$/);
  if (full) return { prefix: full[1], digits: full[2].replace(/^0+/, "") || "0" };
  const digits = digitsOnlyLicense(value);
  return digits ? { prefix: null, digits } : { prefix: null, digits: null };
}

// True only when the supplied license needs the name-search fallback.
export function suppliedLicenseFailed({ licenseValue, firstName, lastName }, index) {
  const supplied = suppliedLicense(licenseValue);
  if (!supplied.digits) return true;
  const rows = (index.get(supplied.digits) ?? []).filter((r) => !supplied.prefix || r.prefix === supplied.prefix);
  if (!rows.length) return true;
  const first = lookupPart(cleanText(firstName).split(/\s+/)[0] ?? "");
  const last = lookupPart(lastName);
  return !rows.some((r) => r.lastName === last && r.firstName === first);
}

export function findLicenseByName({ firstName, lastName, dbprCourseNumber }, byName) {
  const key = personKey(firstName, lastName);
  if (!key) return { ok: false, reason: "noMatch" };
  const named = byName.get(key) ?? [];
  if (!named.length) return { ok: false, reason: "noMatch" };
  const allowed = COURSE_PREFIXES[String(dbprCourseNumber)];
  const eligible = named.filter((r) => allowed && allowed.has(r.prefix));
  if (!eligible.length) return { ok: false, reason: "typeMismatch" };

  const middle = middleOf(firstName);
  if (eligible.length === 1) {
    const only = eligible[0];
    if (middle && only.middleName && !middleAgrees(middle, only.middleName)) {
      return { ok: false, reason: "noMatch" };
    }
    return { ok: true, license: only.license };
  }
  if (middle) {
    const narrowed = eligible.filter((r) => middleAgrees(middle, r.middleName));
    if (narrowed.length === 1) return { ok: true, license: narrowed[0].license };
  }
  return { ok: false, reason: "ambiguous" };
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
  const found = new Set();
  const nodes = (survey.userAnswers?.nodes ?? []).map((answer) => {
    const field = fieldOf(answer.question?.prompt);
    if (field && Object.hasOwn(replacements, field)) {
      found.add(field);
      return { ...answer, textResponse: replacements[field] };
    }
    return answer;
  });
  if (!found.has("license")) {
    nodes.push({ question: { prompt: "License number" }, textResponse: replacements.license });
  }
  return { ...survey, userAnswers: { ...(survey.userAnswers ?? {}), nodes } };
}

export async function recoverLicensesByName({ matches, exceptions }, quizzes, surveys, options = {}) {
  const stats = {
    verifiedSupplied: 0,
    searched: 0,
    recovered: 0,
    noMatch: 0,
    ambiguous: 0,
    typeMismatch: 0,
    blocked: 0,
    lookupFailed: false
  };
  const quizById = new Map(quizzes.map((q) => [String(q.id), q]));
  const isProcessed = options.isProcessed ?? (() => false);
  const plans = [];

  for (const candidate of matches) {
    if (confirmedByEarlierRecovery.has(candidate)) continue;
    const quiz = quizById.get(String(candidate.quizSubmissionId));
    const survey = quiz ? latestSurvey(quiz, surveys) : null;
    if (!quiz || !survey || isProcessed(quiz, survey)) continue;
    plans.push({
      candidate,
      quiz,
      survey,
      licenseValue: candidate.license.full,
      firstName: candidate.firstName,
      lastName: candidate.lastName,
      dbprCourseNumber: candidate.dbprCourseNumber,
      fromAccount: false
    });
  }

  for (const exception of exceptions) {
    const badLicense = exception.reason === LICENSE_FORMAT_ERROR;
    const badName = isNameError(exception.reason);
    if (!badLicense && !badName) continue;
    const quiz = quizById.get(String(exception.quizSubmissionId));
    const survey = quiz ? latestSurvey(quiz, surveys) : null;
    if (!quiz || !survey || isProcessed(quiz, survey)) continue;
    const answers = surveyAnswers(survey);
    // Invalid survey names use only the Thinkific account name already read
    // by the name-recovery step. No additional Thinkific lookup is made here.
    const account = badName ? unresolvedAccountNames.get(exception) : null;
    if (badName && !account) continue;
    const firstName = cleanText(account ? account.firstName : answers.firstName);
    const lastName = cleanText(account ? account.lastName : answers.lastName);
    if (firstName.toLowerCase() === "test" && lastName.toLowerCase() === "test") continue;
    plans.push({
      exception,
      quiz,
      survey,
      licenseValue: answers.license,
      firstName,
      lastName,
      dbprCourseNumber: exception.adminDetails?.dbprCourseNumber,
      fromAccount: badName
    });
  }

  if (!plans.length) return { matches, exceptions, stats };

  const wanted = new Set(plans.map((p) => suppliedLicense(p.licenseValue).digits).filter(Boolean));
  const wantedNames = new Set(plans.map((p) => personKey(p.firstName, p.lastName)).filter(Boolean));
  const byName = new Map();
  let index;
  try {
    index = await loadDbprLicenses(wanted, {
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
      wantedNames,
      byName,
      requireLicenses: true
    });
  } catch {
    // Unknown state: keep existing exceptions, and leave previously accepted
    // well-formed records to the existing reporting path.
    stats.lookupFailed = true;
    return { matches, exceptions, stats };
  }

  const replacements = new Map();
  const added = [];
  const recoveredExceptions = new Set();
  const newExceptions = [];

  for (const plan of plans) {
    stats.verifiedSupplied += 1;
    if (!suppliedLicenseFailed(plan, index)) continue;
    stats.searched += 1;
    const result = findLicenseByName(plan, byName);
    let recovered = null;
    if (result.ok) {
      const changes = { license: result.license };
      if (plan.fromAccount) {
        changes.firstName = plan.firstName;
        changes.lastName = plan.lastName;
      }
      try {
        recovered = buildCandidate(plan.quiz, withAnswers(plan.survey, changes));
      } catch {
        stats.blocked += 1;
      }
    } else {
      stats[result.reason] += 1;
    }

    if (recovered) {
      stats.recovered += 1;
      if (plan.candidate) replacements.set(plan.candidate, recovered);
      else {
        added.push(recovered);
        recoveredExceptions.add(plan.exception);
      }
    } else if (plan.candidate) {
      // Never submit a well-formed license that the state file shows is wrong.
      replacements.set(plan.candidate, null);
      newExceptions.push({
        quizSubmissionId: plan.candidate.quizSubmissionId,
        reason: LICENSE_LOOKUP_FAILED,
        adminDetails: {
          firstName: plan.firstName,
          lastName: plan.lastName,
          studentEmail: cleanText(plan.quiz.user?.email || plan.survey.user?.email),
          submittedLicense: surveyAnswers(plan.survey).license ?? plan.licenseValue,
          courseName: plan.candidate.thinkificCourseName,
          dbprCourseNumber: plan.candidate.dbprCourseNumber,
          completedAt: plan.quiz.completedAt
        },
        diagnostics: surveyDiagnostics(plan.survey)
      });
    }
  }

  return {
    matches: [
      ...matches.flatMap((m) => replacements.has(m) ? (replacements.get(m) ? [replacements.get(m)] : []) : [m]),
      ...added
    ],
    exceptions: [...exceptions.filter((e) => !recoveredExceptions.has(e)), ...newExceptions],
    stats
  };
}
