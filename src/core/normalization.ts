import type { ColorAliasRule } from './types';

/** Default pattern assigned when a Seller SKU has no pattern suffix. */
export const DEFAULT_PATTERN = '(none)';

const ASCII_ALNUM_RE = /^[a-z0-9 ]+$/;
const ASCII_WORD_CHAR_RE = /[a-z0-9]/;

/**
 * Normalizes raw text for alias lookup keys:
 * Unicode NFC normalization, trim, collapse internal whitespace, and lowercase.
 */
export function normalizeMatchKey(raw: string | null | undefined): string {
  if (raw == null) return '';
  return raw.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();
}

/**
 * Normalizes a catalog or parsed pattern, defaulting blank values to `(none)`.
 */
export function normalizePattern(pattern: string | null | undefined): string {
  if (pattern == null) return DEFAULT_PATTERN;
  const trimmed = pattern.normalize('NFC').trim();
  if (trimmed.length === 0 || trimmed.toLowerCase() === DEFAULT_PATTERN) {
    return DEFAULT_PATTERN;
  }
  return trimmed;
}

/**
 * Extracts `(parsed_code, parsed_pattern)` from a raw marketplace Seller SKU.
 *
 * - Matches leading digits (`/^(\d+)/`) as a string (never cast to integer).
 * - Strips `(`, `)`, `-`, and all whitespace from the remainder; defaults to `(none)` if empty.
 * - Returns `{ parsed_code: null, parsed_pattern: '(none)' }` when no leading digits exist.
 */
export function parseSellerSku(sellerSkuRaw: string | null | undefined): {
  parsed_code: string | null;
  parsed_pattern: string;
} {
  if (sellerSkuRaw == null) {
    return { parsed_code: null, parsed_pattern: DEFAULT_PATTERN };
  }

  const trimmed = sellerSkuRaw.normalize('NFC').trim();
  const match = /^(\d+)/.exec(trimmed);
  if (!match) {
    return { parsed_code: null, parsed_pattern: DEFAULT_PATTERN };
  }

  const parsedCode = match[1];
  const remainder = trimmed.slice(parsedCode.length).replace(/[\s()\-]+/g, '');
  const parsedPattern = remainder.length > 0 ? remainder : DEFAULT_PATTERN;

  return {
    parsed_code: parsedCode,
    parsed_pattern: parsedPattern,
  };
}

interface ColorCandidate {
  start: number;
  end: number;
  len: number;
  canonicalColor: string;
  isTokenAlias: boolean;
}

function hasAsciiWordBoundaries(text: string, start: number, end: number): boolean {
  const before = start > 0 ? text[start - 1] : '';
  const after = end < text.length ? text[end] : '';
  return !ASCII_WORD_CHAR_RE.test(before) && !ASCII_WORD_CHAR_RE.test(after);
}

/**
 * Resolves raw marketplace variation text to a canonical Color name.
 *
 * Resolution order:
 * 1. Exact normalized match in `colorAliases` (must point to a valid canonical color).
 * 2. Longest-first non-overlapping scan across token-level `colorAliases` and `canonicalColors`:
 *    - Longest matches consume their character spans first so longer colors (e.g. `น้ำเงิน` vs `เงิน`,
 *      or `ฟ้าเข้ม` vs `ฟ้า`) prevent substring collisions.
 *    - When a compound variation such as `ฟ้าเข้ม` is NOT present in `canonicalColors` or `colorAliases`,
 *      a single matching canonical substring like `ฟ้า` resolves uniquely.
 *    - If two or more distinct canonical colors match non-overlapping spans (ambiguous), returns `null`
 *      so the line surfaces in Needs Attention rather than guessing.
 */
export function resolveColor(
  variationRaw: string | null | undefined,
  canonicalColors: string[],
  colorAliases: ColorAliasRule[],
): string | null {
  const norm = normalizeMatchKey(variationRaw);
  if (norm.length === 0) return null;

  const canonicalByNorm = new Map<string, string>();
  for (const color of canonicalColors) {
    const key = normalizeMatchKey(color);
    if (key.length > 0 && !canonicalByNorm.has(key)) {
      canonicalByNorm.set(key, color);
    }
  }

  if (canonicalByNorm.size === 0) {
    return null;
  }

  const aliasByNorm = new Map<string, string>();
  for (const rule of colorAliases) {
    const rawKey = normalizeMatchKey(rule.raw_variation_norm);
    const targetColor = canonicalByNorm.get(normalizeMatchKey(rule.color));
    if (rawKey.length > 0 && targetColor !== undefined) {
      aliasByNorm.set(rawKey, targetColor);
    }
  }

  // Step 1: Exact normalized match in colorAliases
  const exactAlias = aliasByNorm.get(norm);
  if (exactAlias !== undefined) {
    return exactAlias;
  }

  // Step 2: Longest-first non-overlapping scan of token aliases + canonical colors
  const candidates: ColorCandidate[] = [];

  // Token-level alias matches (split on whitespace and common variation delimiters)
  const tokenRe = /[^\s,/|+()\-]+/g;
  let tokenMatch: RegExpExecArray | null;
  while ((tokenMatch = tokenRe.exec(norm)) !== null) {
    const tokenText = tokenMatch[0];
    const aliasedColor = aliasByNorm.get(tokenText);
    if (aliasedColor !== undefined) {
      candidates.push({
        start: tokenMatch.index,
        end: tokenMatch.index + tokenText.length,
        len: tokenText.length,
        canonicalColor: aliasedColor,
        isTokenAlias: true,
      });
    }
  }

  // Canonical color matches in normalized variation text
  for (const [colorNorm, canonicalColor] of canonicalByNorm.entries()) {
    const enforceAsciiBounds = ASCII_ALNUM_RE.test(colorNorm);
    let searchFrom = 0;
    while (searchFrom <= norm.length - colorNorm.length) {
      const idx = norm.indexOf(colorNorm, searchFrom);
      if (idx === -1) break;
      const end = idx + colorNorm.length;
      if (!enforceAsciiBounds || hasAsciiWordBoundaries(norm, idx, end)) {
        candidates.push({
          start: idx,
          end,
          len: colorNorm.length,
          canonicalColor,
          isTokenAlias: false,
        });
      }
      searchFrom = idx + 1;
    }
  }

  if (candidates.length === 0) {
    return null;
  }

  candidates.sort((a, b) => {
    if (b.len !== a.len) return b.len - a.len;
    if (a.start !== b.start) return a.start - b.start;
    return Number(b.isTokenAlias) - Number(a.isTokenAlias);
  });

  const occupied = new Array<boolean>(norm.length).fill(false);
  const matchedColors = new Set<string>();

  for (const cand of candidates) {
    let overlaps = false;
    for (let i = cand.start; i < cand.end; i++) {
      if (occupied[i]) {
        overlaps = true;
        break;
      }
    }
    if (overlaps) continue;

    for (let i = cand.start; i < cand.end; i++) {
      occupied[i] = true;
    }
    matchedColors.add(cand.canonicalColor);
  }

  if (matchedColors.size === 1) {
    return matchedColors.values().next().value ?? null;
  }

  return null;
}
