/** Default pattern assigned when a Product has no pattern suffix. */
export const DEFAULT_PATTERN = '(none)';

/**
 * Normalizes raw text for exact SKU and alias lookup keys:
 * Unicode NFC normalization, trim, collapse internal whitespace, and lowercase.
 */
export function normalizeMatchKey(raw: string | null | undefined): string {
  if (raw == null) return '';
  return raw.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();
}

/**
 * Normalizes a catalog pattern, defaulting blank values to `(none)`.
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
 * Formats a standardized Stock SKU display code:
 * - `{product_code}-{color}` when `normalizePattern(pattern) === '(none)'`
 * - `{product_code}-{pattern}-{color}` otherwise
 *
 * Applies Unicode NFC normalization and trims all segments while preserving leading zeros.
 */
export function formatStandardSku(
  productCode: string,
  pattern: string | null | undefined,
  color: string,
): string {
  const code = productCode.normalize('NFC').trim();
  const pat = normalizePattern(pattern);
  const col = color.normalize('NFC').trim();

  if (pat === DEFAULT_PATTERN) {
    return `${code}-${col}`;
  }
  return `${code}-${pat}-${col}`;
}
