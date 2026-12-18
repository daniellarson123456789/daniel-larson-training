import nodemailer from "nodemailer";
import { dbprDate } from "./records.js";
import { sendMailWithRetry } from "./mail-delivery.js";

const STUDENT_COURSE_NAMES = Object.freeze({
  "2436207": "14-Hour Continuing Education",
  "2436300": "Sales Post-Licensing",
  "3313434": "Broker Post-Licensing"
});

const SHARE_LINKS = Object.freeze({
  ce: "https://realestatefastpass.com/14ce/",
  post: "https://realestatefastpass.com/post-licensing/",
  home: "https://realestatefastpass.com/"
});

// Share-the-link line, matched to the course the student finished.
// Plain text writes the full URL after the arrow so the link works everywhere;
// the HTML version shows the short label instead (see SHARE_HTML_LABELS).
const SHARE_LINES = Object.freeze({
  "2436207": "Know an agent who needs their 14 hours done fast and with an easy-to-pass exam? Forward \u2192 " + SHARE_LINKS.ce,
  "2436300": "Know a new agent who still needs their post-licensing done fast, and with an easy-to-pass exam? Forward \u2192 " + SHARE_LINKS.post,
  "3313434": "Know a broker who needs their post-licensing done fast, and with an easy-to-pass final exam? Forward \u2192 " + SHARE_LINKS.post
});

const FASTPASS_SHARE_LINES = Object.freeze([
  "When you pass your state exam, please let us know, and tell us which brokerage you joined. We love hearing it.",
  "Know someone who needs to get licensed as fast and painlessly as possible? Forward \u2192 " + SHARE_LINKS.home
]);

// Visible link text in the HTML part of the share lines.
const SHARE_HTML_LABELS = Object.freeze({
  [SHARE_LINKS.ce]: "realestatefastpass.com",
  [SHARE_LINKS.post]: "realestatefastpass.com/post-licensing",
  [SHARE_LINKS.home]: "realestatefastpass.com"
});

function studentConfirmationHtml(text) {
  return text.split("\n\n")
    .map(paragraph => {
      let content = paragraph.replaceAll("&", "&amp;").replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;")
        .replaceAll("\n", "<br>");
      // Longest URLs first so a shorter prefix never splits a longer link.
      for (const url of [
        NEXT_STEP_LINKS.sales,
        NEXT_STEP_LINKS.broker,
        NEXT_STEP_LINKS.fingerprints,
        NEXT_STEP_LINKS.pearson,
        "https://www.trustpilot.com/evaluate/daniellarsontraining.com",
        SHARE_LINKS.ce,
        SHARE_LINKS.post,
        SHARE_LINKS.home,
        "https://realestatefastpass.com",
        "https://www.myfloridalicense.com"
      ]) {
        const shown = url.replaceAll("&", "&amp;");
        // Skip text already inside a link so a shorter URL never nests in a longer one.
        content = content.split(/(<a [^>]*>[\s\S]*?<\/a>)/)
          .map(part => part.startsWith("<a ") ? part : part.replaceAll(shown, `<a href="${shown}">${shown}</a>`))
          .join("");
      }
      // Share lines: show the short label, linked to the full URL.
      for (const [url, label] of Object.entries(SHARE_HTML_LABELS)) {
        content = content.replaceAll(
          "Forward \u2192 " + '<a href="' + url + '">' + url + "</a>",
          "Forward \u2192 " + '<a href="' + url + '">' + label + "</a>"
        );
      }
      // Share lines: italicize the emphasized words in HTML only (plain text stays plain).
      if (content.includes("Forward \u2192 <a ")) {
        content = content.replace("done fast", "done <em>fast</em>")
          .replace("easy-to-pass", "<em>easy-to-pass</em>")
          .replace("as fast and painlessly as possible", "as <em>fast and painlessly</em> as possible");
      }
      return `<p>${content}</p>`;
    }).join("\n");
}

function transporter(env) {
  if (!env.SMTP_USER || !env.SMTP_APP_PASSWORD) throw new Error("SMTP credentials are required.");
  return nodemailer.createTransport({
    host: "smtp.gmail.com",
    port: 465,
    secure: true,
    auth: { user: env.SMTP_USER, pass: env.SMTP_APP_PASSWORD }
  });
}

export async function sendStudentConfirmation(candidate, env = process.env) {
  const courseName = STUDENT_COURSE_NAMES[String(candidate.thinkificCourseId)];
  if (!courseName) throw new Error("Student confirmation course is not mapped.");
  const mail = transporter(env);
  const message = {
    from: `Real Estate FastPass <${env.SMTP_USER}>`,
    to: candidate.studentEmail,
    replyTo: env.SMTP_USER,
    subject: "Your course completion was reported to Florida DBPR",
    text: [
      `Hello ${candidate.firstName},`,
      "",
      "Thank you for choosing Real Estate FastPass, a Daniel Larson Training school, for your required real estate education.",
      "",
      `Your ${courseName} completion was reported to Florida DBPR.`,
      `Completion date: ${dbprDate(candidate.completedAt)}`,
      `License: ${candidate.license.full}`,
      "",
      "DBPR may take up to 48 hours to finish processing the record.",
      "",
      "Completing your education does not automatically renew your license, so be sure to complete the renewal process at https://www.myfloridalicense.com before your license expires.",
      "",
      "Would you take a moment to share a review of your experience on Trustpilot? Your feedback helps future students choose a school and helps us improve our courses.",
      "",
      "Leave a review: https://www.trustpilot.com/evaluate/daniellarsontraining.com",
      "",
      SHARE_LINES[String(candidate.thinkificCourseId)],
      "",
      "Thank you for coming our way,",
      "",
      "Daniel Larson",
      "Real Estate FastPass, a Daniel Larson Training school",
      "239-471-8500",
      "https://realestatefastpass.com"
    ].join("\n")
  };
  await sendMailWithRetry(mail, { ...message, html: studentConfirmationHtml(message.text) });
}

export const NEXT_STEP_LINKS = Object.freeze({
  sales: "https://www.myfloridalicense.com/CheckListDetail.asp?SID=&XACT_DEFN_ID=744&clientCode=2501&xactCode=1010",
  broker: "https://www.myfloridalicense.com/CheckListDetail.asp?SID=&XACT_DEFN_ID=806&clientCode=2501&xactCode=1014",
  fingerprints: "https://www2.myfloridalicense.com/fingerprinting/",
  pearson: "https://www.pearsonvue.com/us/en/fl/realestate.html"
});

// track: "broker" for BROKER FastPass completers, "sales" otherwise.
function nextStepsParagraph(track) {
  const application = track === "broker" ? NEXT_STEP_LINKS.broker : NEXT_STEP_LINKS.sales;
  return "If you applied for your license at MyFloridaLicense.com (" + application + ") and turned in your fingerprints through an FDLE-approved Livescan provider (" + NEXT_STEP_LINKS.fingerprints + "), you will receive approval and permission to register for the test with Pearson (formerly Pearson VUE) at " + NEXT_STEP_LINKS.pearson + ". You'll need the candidate identification number the state provides. When you go to test, make sure to bring a printed copy of your course certificate of completion, as it will be required in order to sit for the exam.";
}

export function fastPassReviewMessage(student, senderAddress) {
  const greeting = student.firstName ? `Hello ${student.firstName},` : "Hello,";
  const text = [
    greeting,
    "",
    "Congratulations on completing your FastPass course and earning your course completion certificate.",
    "",
    "Thank you for choosing Real Estate FastPass, a Daniel Larson Training school, for your required real estate education.",
    "",
    nextStepsParagraph(student.track),
    "",
    "Would you take a moment to share a review of your experience on Trustpilot? Your feedback helps future students choose a school and helps us improve our courses.",
    "",
    "Leave a review: https://www.trustpilot.com/evaluate/daniellarsontraining.com",
    "",
    FASTPASS_SHARE_LINES[0],
    "",
    FASTPASS_SHARE_LINES[1],
    "",
    "Thank you for coming our way,",
    "",
    "Daniel Larson",
    "Real Estate FastPass, a Daniel Larson Training school",
    "239-471-8500",
    "https://realestatefastpass.com"
  ].join("\n");
  return {
    from: `Real Estate FastPass <${senderAddress}>`,
    to: student.studentEmail,
    replyTo: senderAddress,
    subject: "Congratulations on completing your FastPass course",
    text,
    html: studentConfirmationHtml(text)
  };
}

export async function sendFastPassReview(student, env = process.env) {
  if (!student?.studentEmail || !student.studentEmail.includes("@")) throw new Error("Student email is missing.");
  const mail = transporter(env);
  await sendMailWithRetry(mail, fastPassReviewMessage(student, env.SMTP_USER));
}

export async function sendAdminNotice(subject, lines, env = process.env, attachments = []) {
  const mail = transporter(env);
  await sendMailWithRetry(mail, {
    from: `DLT Reporting Bot <${env.SMTP_USER}>`,
    to: env.ADMIN_EMAIL || env.SMTP_USER,
    subject,
    text: lines.join("\n"),
    attachments
  });
}
