// Where "Send feedback" leads: the friends preview's form (docs/release-plan.md, the friends preview).
// Pompom sends nothing itself (rule 7); the user opens the form and pastes what they choose. Set
// for a friends build, which the bundle's checks refuse without it; empty, only the report shows.
export const FEEDBACK_FORM = "";

/** A form's address as the friends' build may carry it: Google Forms, over HTTPS, nothing else. */
export const isFormAddress = (url: string) =>
  /^https:\/\/(docs\.google\.com\/forms\/d\/e\/[\w-]+\/viewform|forms\.gle\/[\w-]+)$/.test(url);
