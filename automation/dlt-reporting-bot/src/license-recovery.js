import { buildCandidate } from "./records.js";

// Safe recovery of license answers that are missing the SL/BK/BL prefix.
// A digits-only answer is accepted only when DBPR's public real-estate license
// file shows exactly one license with those digits AND that license belongs to
// the first and last name the student entered. Anything else stays an exception
// for Daniel to review, exactly as before.

export const LICENSE_FORMAT_ERROR = "License must begin with SL, BK, or BL and end in digits.";
export const DBPR_LICENSE_FILE_URL =
  "https://www2.myfloridalicense.com/sto/file_download/extracts/REALESTATE2501LICENSE_1.csv";

// Course rules: broker post-licensing is for brokers, sales post-licensing is
// for sales associates. CE accepts any real-estate license.
export const COURSE_PREFIXES = Object.freeze({
  "0031262": new Set(["BK", "BL"]),
  "0025288": new Set(["SL"]),
  "0028050": new Set(["SL", "BK", "BL"])
});

function cleanText(value) {
  return String(value ?? "")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// In-memory handoff between recovery steps; never logged or persisted.
export const confirmedByEarlierRecovery = new WeakSet();
export const unresolvedAccountNames = new WeakMap();

// Same cleanup the strict validator already does (case, spaces, dashes, one
// leading #), plus a letter O typed where a zero belongs, but only in the
// digits part. The SL/BK/BL letters never contain an O.
export function tidyLicense(value) {
  let compact = cleanText(value).toUpperCase().replace(/[\s\-\u2010-\u2015]/g, "").replace(/^#/, "");
  const prefixed = compact.match(/^(SL|BK|BL)(.*)$/);
  if (prefixed) return prefixed[1] + prefixed[2].replace(/O/g, "0");
  if (/^[\dO]+$/.test(compact)) return compact.replace(/O/g, "0");
  return compact;
}

export function digitsOnlyLicense(value) {
  const tidy = tidyLicense(value);
  return /^\d{3,10}$/.test(tidy) ? tidy.replace(/^0+/, "") || "0" : null;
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

// Minimal CSV line parser for DBPR's quoted extract.
export function parseCsvLine(line) {
  const out = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"') {
        if (line[i + 1] === '"') { field += '"'; i += 1; } else quoted = false;
      } else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") { out.push(field); field = ""; }
    else field += ch;
  }
  out.push(field);
  return out;
}

// Streams the public DBPR extract once and keeps only rows whose digits are in
// `wanted`. Columns: 1 name "LAST, FIRST MIDDLE", 12 primary status,
// 13 secondary status, 17 license "BK3640645".
export async function loadDbprLicenses(wanted, { fetchImpl = fetch, url = DBPR_LICENSE_FILE_URL, wantedNames = null, byName = null, requireLicenses = false } = {}) {
  const response = await fetchImpl(url, { signal: AbortSignal.timeout(120_000) });
  if (!response.ok || !response.body) throw new Error(`DBPR license file request failed (${response.status}).`);
  const index = new Map();
  let recognized = 0;
  const decoder = new TextDecoder("latin1");
  let buffer = "";
  const handle = (line) => {
    if (!line) return;
    const cols = parseCsvLine(line);
    if (cols.length < 18) return;
    const license = cols[17].trim().toUpperCase();
    const match = license.match(/^(SL|BK|BL)(\d+)$/);
    if (!match) return;
    recognized += 1;
    const digits = match[2].replace(/^0+/, "") || "0";
    const [last = "", given = ""] = cols[1].split(",");
    if (wantedNames && byName) {
      const lastKey = nameKey(last);
      const firstKey = firstNameKey(given);
      const key = lastKey + "|" + firstKey;
      if (wantedNames.has(key)) {
        const list = byName.get(key) ?? [];
        list.push({
          license,
          prefix: match[1],
          lastName: lastKey,
          firstName: firstKey,
          middleName: cleanText(given).split(/\s+/).slice(1).map(nameKey).filter(Boolean)[0] ?? ""
        });
        byName.set(key, list);
      }
    }
    if (!wanted.has(digits)) return;
    const list = index.get(digits) ?? [];
    list.push({
      license,
      prefix: match[1],
      lastName: nameKey(last),
      firstName: firstNameKey(given),
      primaryStatus: cols[12].trim(),
      secondaryStatus: cols[13].trim()
    });
    index.set(digits, list);
  };
  for await (const chunk of response.body) {
    buffer += decoder.decode(chunk, { stream: true });
    let nl;
    while ((nl = buffer.indexOf("\n")) >= 0) {
      handle(buffer.slice(0, nl).replace(/\r$/, ""));
      buffer = buffer.slice(nl + 1);
    }
  }
  buffer += decoder.decode();
  handle(buffer.replace(/\r$/, ""));
  if (requireLicenses && recognized === 0) throw new Error("DBPR license file contained no readable licenses.");
  return index;
}

export function confirmDigitsOnly({ digits, firstName, lastName, dbprCourseNumber }, index) {
  const rows = index.get(digits) ?? [];
  if (rows.length !== 1) return { ok: false, reason: rows.length ? "digits match more than one DBPR license" : "digits not found in DBPR file" };
  const row = rows[0];
  if (row.lastName !== nameKey(lastName) || row.firstName !== firstNameKey(firstName)) {
    return { ok: false, reason: "DBPR name does not match the name supplied" };
  }
  const allowed = COURSE_PREFIXES[String(dbprCourseNumber)];
  if (!allowed || !allowed.has(row.prefix)) return { ok: false, reason: "license type does not fit this course" };
  return { ok: true, license: row.license, status: `${row.primaryStatus}, ${row.secondaryStatus}` };
}

function sameUser(a, b) {
  const aid = String(a.user?.gid ?? "");
  const bid = String(b.user?.gid ?? "");
  if (aid && bid) return aid === bid;
  return String(a.user?.email ?? "").toLowerCase() === String(b.user?.email ?? "").toLowerCase();
}

function surveyAnswers(survey) {
  const values = {};
  for (const answer of survey?.userAnswers?.nodes ?? []) {
    const prompt = cleanText(answer.question?.prompt).toLowerCase().replace(/[\s\u200B-\u200D\uFEFF]/g, "");
    if (prompt.includes("firstname")) values.firstName = answer.textResponse;
    else if (prompt.includes("lastname")) values.lastName = answer.textResponse;
    else if (/license(?:number|#)/.test(prompt)) values.license = answer.textResponse;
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

function withLicense(survey, license) {
  const nodes = (survey.userAnswers?.nodes ?? []).map((answer) => {
    const prompt = cleanText(answer.question?.prompt).toLowerCase().replace(/[\s\u200B-\u200D\uFEFF]/g, "");
    return /license(?:number|#)/.test(prompt) ? { ...answer, textResponse: license } : answer;
  });
  return { ...survey, userAnswers: { ...(survey.userAnswers ?? {}), nodes } };
}

// Takes the output of matchCandidates and tries to rescue license-format
// exceptions. Returns new matches/exceptions plus redacted counts.
export async function recoverLicenseExceptions({ matches, exceptions }, quizzes, surveys, options = {}) {
  const quizById = new Map(quizzes.map((q) => [String(q.id), q]));
  const plans = [];
  for (const exception of exceptions) {
    if (exception.reason !== LICENSE_FORMAT_ERROR) continue;
    const quiz = quizById.get(String(exception.quizSubmissionId));
    const survey = quiz ? latestSurvey(quiz, surveys) : null;
    if (!quiz || !survey) continue;
    const answers = surveyAnswers(survey);
    plans.push({ exception, quiz, survey, answers, tidy: tidyLicense(answers.license) });
  }
  const stats = { checked: plans.length, recoveredByCleanup: 0, recoveredByDbprLookup: 0, lookupFailed: false };
  if (!plans.length) return { matches, exceptions, stats };

  const wanted = new Set(plans.map((p) => digitsOnlyLicense(p.answers.license)).filter(Boolean));
  let index = null;
  if (wanted.size) {
    try {
      index = await (options.loadLicenses ?? loadDbprLicenses)(wanted);
    } catch {
      stats.lookupFailed = true;
    }
  }

  const recovered = new Map();
  for (const plan of plans) {
    let license = null;
    let byCleanup = false;
    if (/^(SL|BK|BL)\d{1,10}$/.test(plan.tidy)) {
      // Only a formatting fix (letter O typed for zero, dash variants).
      license = plan.tidy;
      byCleanup = true;
    } else {
      const digits = digitsOnlyLicense(plan.answers.license);
      if (digits && index) {
        const course = plan.exception.adminDetails?.dbprCourseNumber;
        const result = confirmDigitsOnly({
          digits,
          firstName: plan.answers.firstName,
          lastName: plan.answers.lastName,
          dbprCourseNumber: course
        }, index);
        if (result.ok) {
          license = result.license;
          stats.recoveredByDbprLookup += 1;
        }
      }
    }
    if (!license) continue;
    try {
      const candidate = buildCandidate(plan.quiz, withLicense(plan.survey, license));
      recovered.set(plan.exception, candidate);
      if (byCleanup) stats.recoveredByCleanup += 1;
      else confirmedByEarlierRecovery.add(candidate);
    } catch {
      if (!byCleanup) stats.recoveredByDbprLookup -= 1;
    }
  }
  return {
    matches: [...matches, ...recovered.values()],
    exceptions: exceptions.filter((e) => !recovered.has(e)),
    stats
  };
}
