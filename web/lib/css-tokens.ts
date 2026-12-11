/** Reads the custom properties declared in the first `:root { … }` block of a stylesheet. */
export function readRootTokens(css: string): Record<string, string> {
  const block = /:root\s*\{([^}]*)\}/.exec(css);
  if (!block) return {};
  const tokens: Record<string, string> = {};
  for (const match of block[1].matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
    tokens[match[1]] = match[2].trim();
  }
  return tokens;
}
