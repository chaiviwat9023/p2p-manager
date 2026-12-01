import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PATTERN,
  normalizeMatchKey,
  normalizePattern,
  parseSellerSku,
  resolveColor,
} from '../normalization';
import type { ColorAliasRule } from '../types';

describe('normalizeMatchKey & normalizePattern', () => {
  it('normalizes Unicode NFC, trims, collapses whitespace, and lowercases match keys', () => {
    expect(normalizeMatchKey(null)).toBe('');
    expect(normalizeMatchKey(undefined)).toBe('');
    expect(normalizeMatchKey('   Black   /   XL  ')).toBe('black / xl');
    expect(normalizeMatchKey('  สี   น้ำเงิน  ')).toBe('สี น้ำเงิน');
    // NFD decomposed Hangul/Latin or accented characters normalize to NFC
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

describe('parseSellerSku (A3)', () => {
  it('normalizes all formatting variants of 3941 + ช้าง to ("3941", "ช้าง")', () => {
    const variants = ['3941(ช้าง)', '3941 (ช้าง)', '3941 ช้าง', '3941ช้าง', ' 3941 - (ช้าง) '];
    for (const raw of variants) {
      expect(parseSellerSku(raw)).toEqual({
        parsed_code: '3941',
        parsed_pattern: 'ช้าง',
      });
    }
  });

  it('defaults digit-only SKUs to "(none)" pattern', () => {
    expect(parseSellerSku('3941')).toEqual({
      parsed_code: '3941',
      parsed_pattern: '(none)',
    });
    expect(parseSellerSku(' 3941 - () ')).toEqual({
      parsed_code: '3941',
      parsed_pattern: '(none)',
    });
  });

  it('preserves leading-zero product codes as strings (never cast to integer)', () => {
    expect(parseSellerSku('0042(ช้าง)')).toEqual({
      parsed_code: '0042',
      parsed_pattern: 'ช้าง',
    });
    expect(parseSellerSku('0394')).toEqual({
      parsed_code: '0394',
      parsed_pattern: '(none)',
    });
    expect(parseSellerSku('0007 พื้น')).toEqual({
      parsed_code: '0007',
      parsed_pattern: 'พื้น',
    });
  });

  it('supports rare/custom patterns such as พื้น without hardcoded lists', () => {
    expect(parseSellerSku('3839(พื้น)')).toEqual({
      parsed_code: '3839',
      parsed_pattern: 'พื้น',
    });
    expect(parseSellerSku('3839 พื้น')).toEqual({
      parsed_code: '3839',
      parsed_pattern: 'พื้น',
    });
  });

  it('returns parsed_code: null when Seller SKU is blank or has no leading digits', () => {
    for (const raw of [null, undefined, '', '   ', 'ช้างล้วน', 'SKU-3941']) {
      expect(parseSellerSku(raw)).toEqual({
        parsed_code: null,
        parsed_pattern: '(none)',
      });
    }
  });
});

describe('resolveColor (A3 / A6)', () => {
  const baseColors = ['ขาว', 'ดำ', 'น้ำตาล', 'แดง', 'น้ำเงิน', 'ฟ้า', 'เขียว'];

  it('resolves exact and token-level Color Aliases case- and whitespace-insensitively', () => {
    const aliases: ColorAliasRule[] = [
      { raw_variation_norm: 'สีดำ', color: 'ดำ' },
      { raw_variation_norm: 'navy blue', color: 'น้ำเงิน' },
      { raw_variation_norm: 'bk', color: 'ดำ' },
    ];

    expect(resolveColor('  สีดำ  ', baseColors, aliases)).toBe('ดำ');
    expect(resolveColor('NAVY   BLUE', baseColors, aliases)).toBe('น้ำเงิน');
    expect(resolveColor('BK / Free Size', baseColors, aliases)).toBe('ดำ');
    expect(resolveColor('สีดำ, XL', baseColors, aliases)).toBe('ดำ');
  });

  it('resolves longest-match color without substring collision', () => {
    // Both 'น้ำเงิน' and 'เงิน' exist in catalog -> 'สีน้ำเงิน' must match 'น้ำเงิน', not 'เงิน' or become ambiguous
    const colorsWithSilver = [...baseColors, 'เงิน'];
    expect(resolveColor('สีน้ำเงิน', colorsWithSilver, [])).toBe('น้ำเงิน');
    expect(resolveColor('เงิน', colorsWithSilver, [])).toBe('เงิน');

    // Both 'ฟ้าเข้ม' and 'ฟ้า' exist in catalog -> 'ฟ้าเข้ม' must match 'ฟ้าเข้ม'
    const colorsWithDarkSky = [...baseColors, 'ฟ้าเข้ม'];
    expect(resolveColor('ฟ้าเข้ม M', colorsWithDarkSky, [])).toBe('ฟ้าเข้ม');

    // When only 'ฟ้า' is in catalog, 'ฟ้าเข้ม' still uniquely matches 'ฟ้า'
    expect(resolveColor('ฟ้าเข้ม', baseColors, [])).toBe('ฟ้า');
  });

  it('enforces ASCII word boundaries for English canonical colors', () => {
    const englishColors = ['red', 'blue'];
    expect(resolveColor('red / L', englishColors, [])).toBe('red');
    expect(resolveColor('shredded', englishColors, [])).toBeNull();
  });

  it('returns null when multiple distinct colors match (ambiguous) or none match', () => {
    expect(resolveColor('ดำ/ขาว', baseColors, [])).toBeNull();
    expect(resolveColor('แดง น้ำเงิน', baseColors, [])).toBeNull();
    expect(resolveColor('คละสี', baseColors, [])).toBeNull();
    expect(resolveColor('', baseColors, [])).toBeNull();
    expect(resolveColor(null, baseColors, [])).toBeNull();
  });

  it('resolves cleanly when the same canonical color appears more than once', () => {
    expect(resolveColor('ดำ / สีดำ', baseColors, [{ raw_variation_norm: 'สีดำ', color: 'ดำ' }])).toBe(
      'ดำ',
    );
  });
});
