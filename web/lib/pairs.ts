export type Language = "bn" | "en" | "ja";
export type PairCode = "bn-en" | "bn-ja" | "en-ja";

// Each room runs exactly one language pair; a participant picks one language from
// the pair and hears the other. Keep the canonical order (bn < en < ja) so that
// "ja-bn" and "bn-ja" are treated as the same pair.
export const LANGUAGE_PAIRS: Record<PairCode, readonly [Language, Language]> = {
  "bn-en": ["bn", "en"],
  "bn-ja": ["bn", "ja"],
  "en-ja": ["en", "ja"],
};

export function isPairCode(value: unknown): value is PairCode {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(LANGUAGE_PAIRS, value);
}

/** Canonicalize a pair code ("JA-BN", "bn_ja", "bn, ja" -> "bn-ja"), or "" if unknown. */
export function normalizePair(value: string): PairCode | "" {
  const parts = value
    .toLowerCase()
    .replace(/[_,]/g, "-")
    .split("-")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  if (parts.length !== 2 || parts[0] === parts[1]) return "";
  const code = [`${parts[0]}-${parts[1]}`, `${parts[1]}-${parts[0]}`].find(isPairCode);
  return code ?? "";
}
