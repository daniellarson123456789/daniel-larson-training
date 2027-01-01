// Florida DBPR course search (Real Estate board), provider Daniel Larson Training. Checked on the DBPR site Dec 14, 2026.
// Keep the leading zeroes. The course number is separate from the school license.
export const ceRecord = {
  course: "0028050",
  provider: "0008759",
  school: "ZH1002860",
  providerName: "Daniel Larson Training",
  lookup: "https://www.myfloridalicense.com/portalsearches/CESearch",
  licenseLookup: "https://www.myfloridalicense.com/portalsearches/VerifyLicensee?Mode=0",
} as const;

export const ceIdentification = {
  courseCode: ceRecord.course,
  identifier: { "@type": "PropertyValue", propertyID: "Florida DBPR course number", value: ceRecord.course },
};

/** Other DBPR course numbers (DBPR course search, checked Dec 14, 2026). Course 1 (sales pre-license, 0025287) added after the Dec 17, 2026 DBPR renewal approval. */
export const dbprCourses = { salesPre: "0025287", salesPost: "0025288", brokerPost: "0031262", brokerPre: "0028960" } as const;
export const dbprId = (n: string) => ({ "@type": "PropertyValue", propertyID: "Florida DBPR course number", value: n });

/** DBPR course search listing, exact titles and hours (checked Dec 14, 2026). Course 1 (0025287) added after the Dec 17, 2026 DBPR renewal approval. */
export const dbprListing = {
  "0025287": { title: "(DISTANCE) SALES PRE LICENSE", hours: 63 },
  "0028050": { title: "(CORRESPONDENCE) CONTINUING EDUCATION", hours: 14 },
  "0025288": { title: "(DISTANCE) SALES POST LICENSE", hours: 45 },
  "0031262": { title: "(DISTANCE) BROKER POST LICENSE", hours: 60 },
  "0028960": { title: "(DISTANCE) BROKER PRE LICENSE", hours: 72 },
} as const;
export type DbprNumber = keyof typeof dbprListing;
export const dbprTitle = (n: DbprNumber) => dbprListing[n].title;
export const providerId = { "@type": "PropertyValue", propertyID: "Florida DBPR education provider number", value: ceRecord.provider };
/** DBPR lines for under a buy button: one block per course ("DBPR course #X · TITLE · N hours"), no provider name (it is redundant next to the course number).
 *  On a narrow screen a course breaks after the number; the title and hours stay together. */
export const dbprLine = (numbers: DbprNumber[]) =>
  numbers
    .map((n) => '<span class="ce-course"><span class="ce-seg">DBPR course <strong>#' + n + '</strong> &middot;</span> <span class="ce-seg">' + dbprListing[n].title + ' &middot; ' + dbprListing[n].hours + ' hours</span></span>')
    .join("");
