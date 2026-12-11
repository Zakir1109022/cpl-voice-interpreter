// Copy for the staff home page. Only features unique to this interpreter are
// listed; language pairs come from app/components/language-info.ts.

export type FeatureIcon = "simultaneous" | "interpretation-only" | "invisible" | "signed-link";
export type Feature = { id: FeatureIcon; title: string; body: string };
export type Step = { title: string; body: string };

export const HERO: { eyebrow: string; title: string; subtitle: string } = {
  eyebrow: "Live meeting interpretation",
  title: "Live interpretation for client meetings",
  subtitle: "Everyone speaks their language. Everyone hears theirs.",
};

export const FEATURES: readonly Feature[] = [
  {
    id: "simultaneous",
    title: "Simultaneous",
    body: "Interpretation follows about one sentence behind the speaker, while they keep talking.",
  },
  {
    id: "interpretation-only",
    title: "Interpretation only",
    body: "Raw voices are muted, so each person hears only their own language.",
  },
  {
    id: "invisible",
    title: "Invisible interpreter",
    body: "No bot in the participant list or the video grid.",
  },
  {
    id: "signed-link",
    title: "Signed links",
    body: "Clients join by link with no account; links expire after 7 days.",
  },
];

export const STEPS: readonly Step[] = [
  { title: "Create", body: "Pick the language pair and create the meeting." },
  { title: "Share link", body: "Copy the signed link and send it to your client." },
  { title: "Clients join", body: "They enter a name and pick their language." },
  { title: "Talk", body: "Unmute and speak; everyone hears the interpretation." },
];

export const CLOSING: { title: string; subtitle: string } = {
  title: "Ready for today's meeting?",
  subtitle: "Create a meeting and send the link in under a minute.",
};
