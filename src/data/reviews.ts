// Selected, verbatim excerpts from individual Trustpilot reviews.
// Dates are the dates Trustpilot shows (publication date, Eastern time).
// Refreshed automatically every Monday with the deals-site price check (price-check/refresh-reviews.mjs in the deals repo).
export const trustpilotProfileUrl = "https://www.trustpilot.com/review/daniellarsontraining.com";

export const reviews = {
  tp6b31a97c8a944738fa3312a3: {
    name: "Tara",
    excerpt: "This post licensing course literally bought me back my time!! I originally signed up for a post 45 course with another company, and it was taking me so long to complete, it actually expired. I found Real Estate Fast Pass on a Google search for fastest post licensing course, and I signed up immediately. I completed the course in two days with minimal effort. It offered options to suit different learning styles and had engaging content and real-world tips for succeeding in real estate. Daniel was incredibly responsive and personable, replying to my email within minutes, even though it was after hours on a holiday week. I will definitely check it out for future CE courses, and I recommend it to anyone who wants to spend less time on CE and more time closing deals!",
    topic: "Quick and painless post licensing",
    url: "https://www.trustpilot.com/reviews/6b31a97c8a944738fa3312a3",
    date: "2026-12-27",
    dateLabel: "December 27, 2026",
    rating: 5,
  },
  tp6b31a4d413c8d1eeb33f3898: {
    name: "Emil Ghobrial",
    excerpt: "I completed my 45-hour Florida post-licensing course through Daniel Larson Training's FastPass program. The course was straightforward, well organized, and let me move at my own pace without wasting time. What impressed me most was Daniel himself. He is very responsive — when I couldn't locate the final exam in the portal, I emailed him and he personally checked my account and replied quickly, even over the Christmas holiday. That kind of support makes a real difference. If you need your Florida post-licensing done efficiently with someone who actually answers when you reach out, I highly recommend Daniel Larson Training.",
    topic: "Fast, straightforward post-licensing — and Daniel actually responds",
    url: "https://www.trustpilot.com/reviews/6b31a4d413c8d1eeb33f3898",
    date: "2026-12-27",
    dateLabel: "December 27, 2026",
    rating: 5,
  },
  tp6b21a70e04bc109e3e734f2a: {
    name: "Anne Lauer",
    excerpt: "Loved the class structure.",
    topic: "Loved the class structure.",
    url: "https://www.trustpilot.com/reviews/6b21a70e04bc109e3e734f2a",
    date: "2026-12-15",
    dateLabel: "December 15, 2026",
    rating: 5,
  },
  tp6b08a29ab571d8f2c42fe8fe: {
    name: "Shlomo Albert",
    excerpt: "LIFE CHANGING!!!!!!! HIGHLY RECOMMEND!! 40 minutes and I finished the entire Course and Test! Invaluable! Do you want to save time and studying? Use your Resources*** while you take the test, which guides you easily to complete your liscense, Maximizing your effort and time in less than an hour vs 65 hours!",
    topic: "LIFE CHANGING!!!!!! 40 minutes and I finished The Course and Test!",
    url: "https://www.trustpilot.com/reviews/6b08a29ab571d8f2c42fe8fe",
    date: "2026-11-26",
    dateLabel: "November 26, 2026",
    rating: 5,
  },
  tp6b0094df6f38a4cf4d5e005e: {
    name: "Mike Milano",
    excerpt: "Exceptional customer service. Plus course material that is easy to follow and understand. The final exam questions are also easy to follow and understand. Overall, I had an excellent experience and highly recommend this course to others.",
    topic: "Exceptional customer service",
    url: "https://www.trustpilot.com/reviews/6b0094df6f38a4cf4d5e005e",
    date: "2026-11-20",
    dateLabel: "November 20, 2026",
    rating: 5,
  },
  tp6af4e20899ebec396600bb78: {
    name: "Nick Tyler",
    excerpt: "Great Help and Awesome experience",
    topic: "Great Help and Awesome experience",
    url: "https://www.trustpilot.com/reviews/6af4e20899ebec396600bb78",
    date: "2026-11-11",
    dateLabel: "November 11, 2026",
    rating: 5,
  },
} as const;

export const reviewSelections = {
  school: {
    title: "Student experiences on Trustpilot",
    intro: "Selected customer reviews about licensing, renewal education, and instructor support. Read the full reviews on Trustpilot.",
    ids: ["tp6b31a97c8a944738fa3312a3","tp6b31a4d413c8d1eeb33f3898","tp6b21a70e04bc109e3e734f2a","tp6b08a29ab571d8f2c42fe8fe","tp6b0094df6f38a4cf4d5e005e","tp6af4e20899ebec396600bb78"],
  },
  broker: {
    title: "Broker licensing feedback + student experiences",
    intro: "Feedback from a current broker licensing student, plus reviews of teaching, study materials, and support across the school.",
    ids: ["tp6b31a97c8a944738fa3312a3","tp6b31a4d413c8d1eeb33f3898","tp6b21a70e04bc109e3e734f2a","tp6b08a29ab571d8f2c42fe8fe","tp6b0094df6f38a4cf4d5e005e","tp6af4e20899ebec396600bb78"],
  },
  post: {
    title: "Post-Licensing feedback + student experiences",
    intro: "Feedback from a 45-hour Sales Post-Licensing student, plus reviews of flexible study, course navigation, and school support.",
    ids: ["tp6b31a97c8a944738fa3312a3","tp6b31a4d413c8d1eeb33f3898","tp6b21a70e04bc109e3e734f2a","tp6b08a29ab571d8f2c42fe8fe","tp6b0094df6f38a4cf4d5e005e","tp6af4e20899ebec396600bb78"],
  },
  ce: {
    title: "CE feedback + student experiences",
    intro: "Feedback on completing continuing education, plus reviews of flexible study, course navigation, and school support.",
    ids: ["tp6b31a97c8a944738fa3312a3","tp6b31a4d413c8d1eeb33f3898","tp6b21a70e04bc109e3e734f2a","tp6b08a29ab571d8f2c42fe8fe","tp6b0094df6f38a4cf4d5e005e","tp6af4e20899ebec396600bb78"],
  },
} as const;

export type ReviewContext = keyof typeof reviewSelections;
