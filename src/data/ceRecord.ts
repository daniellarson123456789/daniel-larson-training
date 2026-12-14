// DBPR Real Estate course search, provider Daniel Larson Training, requirement LAW.
// Keep the leading zeroes. This is the course record, separate from the school license.
export const ceRecord = {
  course: "0028050",
  provider: "0008759",
  school: "ZH1002860",
  providerName: "Daniel Larson Training",
  lookup: "https://www.myfloridalicense.com/portalsearches/CESearch",
  licenseLookup: "https://www.myfloridalicense.com/portalsearches/VerifyLicensee?Mode=0",
  revised: "2026-12-14",
} as const;

export const ceIdentification = {
  courseCode: ceRecord.course,
  identifier: { "@type": "PropertyValue", propertyID: "Florida DBPR course number", value: ceRecord.course },
  educationalLevel: "Continuing education after the first Florida real estate license renewal",
  coursePrerequisites: "Florida real estate licensees who have completed post-licensing",
  teaches: ["Core Law", "Ethics and Business Practices", "Real estate specialty topics"],
};
export const providerId = { "@type": "PropertyValue", propertyID: "Florida DBPR education provider number", value: ceRecord.provider };
