import { LANGUAGE_PAIRS, isPairCode, type Language, type PairCode } from "@/lib/pairs";

export const LANGUAGE_INFO: Record<Language, { code: string; name: string; native: string }> = {
  en: { code: "EN", name: "English", native: "English" },
  bn: { code: "BN", name: "Bengali", native: "বাংলা" },
  ja: { code: "JA", name: "Japanese", native: "日本語" },
};

// One room runs exactly one pair; a participant picks one language and hears the
// other. Keep the same canonical order as the agent/token (bn < en < ja).
export const PAIR_INFO: Record<PairCode, { languages: readonly [Language, Language]; label: string }> = {
  "bn-en": { languages: LANGUAGE_PAIRS["bn-en"], label: "Bengali ⇄ English" },
  "bn-ja": { languages: LANGUAGE_PAIRS["bn-ja"], label: "Bengali ⇄ Japanese" },
  "en-ja": { languages: LANGUAGE_PAIRS["en-ja"], label: "English ⇄ Japanese" },
};
export const PAIR_ORDER: readonly PairCode[] = ["bn-en", "bn-ja", "en-ja"];
export const DEFAULT_PAIR: PairCode = "bn-en";

export function isLanguage(value: unknown): value is Language {
  return value === "bn" || value === "en" || value === "ja";
}

export const isPair = isPairCode;

export function languagesOf(pair: PairCode): readonly Language[] {
  return PAIR_INFO[pair].languages;
}

export function targetOf(language: Language, pair: PairCode): Language {
  const [first, second] = PAIR_INFO[pair].languages;
  return language === first ? second : first;
}
