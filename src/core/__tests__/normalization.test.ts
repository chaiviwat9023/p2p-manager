import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PATTERN,
  formatStandardSku,
  normalizeMatchKey,
  normalizePattern,
} from '../normalization';

describe('normalizeMatchKey & normalizePattern', () => {
  it('normalizes Unicode NFC, trims, collapses whitespace, and lowercases match keys', () => {
    expect(normalizeMatchKey(null)).toBe('');
    expect(normalizeMatchKey(undefined)).toBe('');
    expect(normalizeMatchKey('   Black   /   XL  ')).toBe('black / xl');
    expect(normalizeMatchKey('  สี   น้ำเงิน  ')).toBe('สี น้ำเงิน');
    // NFD decomposed accented characters normalize to NFC
    expect(normalizeMatchKey('Cafe\u0301')).toBe('café');
  });

  it('normalizes blank or "(none)" patterns to DEFAULT_PATTERN and preserves custom patterns', () => {
    expect(DEFAULT_PATTERN).toBe('(none)');
    expect(normalizePattern(null)).toBe('(none)');
    expect(normalizePattern(undefined)).toBe('(none)');
    expect(normalizePattern('')).toBe('(none)');
    expect(normalizePattern('   ')).toBe('(none)');
    expect(normalizePattern('(NONE)')).toBe('(none)');
    expect(normalizePattern('  พื้น  ')).toBe('พื้น');
  });
});

describe('formatStandardSku', () => {
  it('formats {product_code}-{pattern}-{color} when pattern is present', () => {
    expect(formatStandardSku('3941', 'ช้าง', 'ดำ')).toBe('3941-ช้าง-ดำ');
    expect(formatStandardSku(' 3839 ', ' พื้น ', ' เขียว ')).toBe('3839-พื้น-เขียว');
  });

  it('omits pattern segment when pattern is "(none)", blank, null, or undefined', () => {
    expect(formatStandardSku('3941', '(none)', 'ดำ')).toBe('3941-ดำ');
    expect(formatStandardSku('3941', '(NONE)', 'ขาว')).toBe('3941-ขาว');
    expect(formatStandardSku('3941', '', 'ขาว')).toBe('3941-ขาว');
    expect(formatStandardSku('3941', '   ', 'ขาว')).toBe('3941-ขาว');
    expect(formatStandardSku('3941', null, 'ดำ')).toBe('3941-ดำ');
    expect(formatStandardSku('3941', undefined, 'ดำ')).toBe('3941-ดำ');
  });

  it('preserves leading-zero product codes as strings', () => {
    expect(formatStandardSku('0042', 'ช้าง', 'แดง')).toBe('0042-ช้าง-แดง');
    expect(formatStandardSku('0394', '(none)', 'น้ำเงิน')).toBe('0394-น้ำเงิน');
  });

  it('applies Unicode NFC normalization to all segments', () => {
    expect(formatStandardSku('3941', 'Cafe\u0301', 'Noir\u0301')).toBe('3941-Café-Noiŕ');
  });
});
