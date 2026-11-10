import Decimal from 'decimal.js';
import { describe, expect, it } from 'vitest';
import { D, isZero, toDisplay, type DecimalInput } from '../src/engine/decimal';
import { EngineError, type EngineErrorCode } from '../src/engine/errors';
import { nativeValue, valueUsd } from '../src/engine/units';
import type { Currency, QuoteBasis } from '../src/engine/types';

function captureError(fn: () => unknown): EngineError {
  try {
    fn();
  } catch (error) {
    if (error instanceof EngineError) {
      return error;
    }
    throw error;
  }
  throw new Error('Expected the function to throw an EngineError.');
}

function expectErrorCode(fn: () => unknown, code: EngineErrorCode): void {
  expect(captureError(fn).code).toBe(code);
}

describe('nativeValue', () => {
  it('values units quoted per unit (CEDEAR, acceptance test 4)', () => {
    expect(nativeValue('400', '12.13', 'per_unit')).toBe('4852');
  });

  it('values bonds quoted per 100 VN', () => {
    expect(nativeValue('10000', '110.6', 'per_100_vn')).toBe('11060');
  });

  it('values notes quoted as percent of par (acceptance test 3)', () => {
    expect(nativeValue('10000', '98.5', 'percent_of_par')).toBe('9850');
  });

  it('values FCI cuotapartes (acceptance test 5)', () => {
    expect(nativeValue('25', '1234.56', 'per_cuotaparte')).toBe('30864');
  });

  it('allows a zero quantity and returns zero', () => {
    expect(nativeValue('0', '10', 'per_unit')).toBe('0');
  });

  it('allows a zero price for valuation', () => {
    expect(nativeValue('100', '0', 'per_unit')).toBe('0');
    expect(nativeValue('10000', '0', 'percent_of_par')).toBe('0');
  });

  it('rejects invalid quantities with typed errors', () => {
    expectErrorCode(() => nativeValue('abc', '10', 'per_unit'), 'INVALID_QUANTITY');
    expectErrorCode(() => nativeValue('-1', '10', 'per_unit'), 'INVALID_QUANTITY');
  });

  it('rejects invalid prices with typed errors', () => {
    expectErrorCode(() => nativeValue('1', 'abc', 'per_unit'), 'INVALID_PRICE');
    expectErrorCode(() => nativeValue('1', '-10', 'per_unit'), 'INVALID_PRICE');
  });

  it('rejects an unsupported quote basis', () => {
    expectErrorCode(
      () => nativeValue('1', '10', 'per_bond' as QuoteBasis),
      'INVALID_QUOTE_BASIS',
    );
  });
});

describe('valueUsd', () => {
  it('converts ARS amounts for a bond at FX 1570 (acceptance test 3)', () => {
    expect(valueUsd('9850', 'ARS', '1570')).toBe('6.273885350318471337579617834');
  });

  it('keeps USD amounts unchanged (acceptance test 4)', () => {
    expect(valueUsd('4852', 'USD')).toBe('4852');
    expect(valueUsd('4852', 'USD', '1570')).toBe('4852');
  });

  it('converts ARS cuotapartes at FX 1570 (acceptance test 5)', () => {
    expect(valueUsd('30864', 'ARS', '1570')).toBe('19.65859872611464968152866242');
  });

  it('uses the per-platform FX rate (acceptance test 6)', () => {
    expect(valueUsd('1000', 'ARS', '1564.31')).toBe('0.6392594818162640397363693897');
    expect(valueUsd('1000', 'ARS', '1570.65')).toBe('0.6366790819087638875624741349');
  });

  it('requires an FX rate for ARS amounts', () => {
    expectErrorCode(() => valueUsd('1000', 'ARS'), 'MISSING_FX');
    expectErrorCode(() => valueUsd('1000', 'ARS', '0'), 'INVALID_FX');
    expectErrorCode(() => valueUsd('1000', 'ARS', 'abc'), 'INVALID_FX');
  });

  it('rejects unknown currencies instead of assuming ARS', () => {
    expectErrorCode(() => valueUsd('1000', 'EUR' as Currency, '1570'), 'INVALID_CURRENCY');
  });
});

describe('D', () => {
  it('accepts decimal strings and Decimal instances', () => {
    expect(D('0.1').plus(D('0.2')).toString()).toBe('0.3');
    expect(D(new Decimal('1.5')).toString()).toBe('1.5');
  });

  it('rejects runtime numbers', () => {
    expectErrorCode(() => D(123 as unknown as DecimalInput), 'INVALID_DECIMAL');
  });

  it('rejects hex and exponent notation', () => {
    expectErrorCode(() => D('0x11'), 'INVALID_DECIMAL');
    expectErrorCode(() => D('1e5'), 'INVALID_DECIMAL');
  });

  it('rejects empty, whitespace, NaN, and Infinity strings', () => {
    expectErrorCode(() => D(''), 'INVALID_DECIMAL');
    expectErrorCode(() => D('   '), 'INVALID_DECIMAL');
    expectErrorCode(() => D('NaN'), 'INVALID_DECIMAL');
    expectErrorCode(() => D('Infinity'), 'INVALID_DECIMAL');
  });
});

describe('decimal helpers', () => {
  it('rounds for display with ROUND_HALF_UP', () => {
    expect(toDisplay('1234.565')).toBe('1234.57');
    expect(toDisplay('13.335', 'percent')).toBe('13.34');
  });

  it('keeps FX between 2 and 4 decimals', () => {
    expect(toDisplay('1564.31', 'fx')).toBe('1564.31');
    expect(toDisplay('1564.3', 'fx')).toBe('1564.30');
    expect(toDisplay('1564.31234', 'fx')).toBe('1564.3123');
  });

  it('shows quantities and unit prices with up to 6 decimals', () => {
    expect(toDisplay('0.12345678', 'quantity')).toBe('0.123457');
    expect(toDisplay('0.1000000', 'quantity')).toBe('0.1');
    expect(toDisplay('12.13', 'unitPrice')).toBe('12.13');
  });

  it('uses the documented zero epsilon', () => {
    expect(isZero('0.0000000000001')).toBe(true);
    expect(isZero('0.000000000001')).toBe(false);
    expect(isZero('0')).toBe(true);
  });
});
