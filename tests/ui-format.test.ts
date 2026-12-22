import { describe, expect, it } from 'vitest';
import {
  formatArs,
  formatDate,
  formatDateTime,
  formatDays,
  formatNativePrice,
  formatPercent,
  formatQuantity,
  formatSignedPercent,
  formatSignedUsd,
  formatUsd,
  todayIso,
} from '../src/presentation/format';

describe('ui formatting', () => {
  it('formats USD amounts with the es-AR grouping', () => {
    expect(formatUsd('15350.528368662327')).toBe('USD 15.350,53');
    expect(formatUsd('-1234.5')).toBe('-USD 1.234,50');
  });

  it('adds a plus sign only to positive signed USD values', () => {
    expect(formatSignedUsd('202.929936')).toBe('+USD 202,93');
    expect(formatSignedUsd('-12.1')).toBe('-USD 12,10');
    expect(formatSignedUsd('0')).toBe('USD 0,00');
  });

  it('formats native ARS amounts and native prices', () => {
    expect(formatArs('28560')).toBe('ARS 28.560');
    expect(formatArs('1234.56')).toBe('ARS 1.234,56');
    expect(formatNativePrice('USD', '106')).toBe('USD 106,00');
  });

  it('formats percentage points with a stable decimal count', () => {
    expect(formatPercent('91.856957', 1)).toBe('91,9 %');
    expect(formatPercent('7.42', 2)).toBe('7,42 %');
    expect(formatSignedPercent('10.2489')).toBe('+10,25 %');
  });

  it('formats quantities and ISO dates', () => {
    expect(formatQuantity('10000')).toBe('10.000');
    expect(formatQuantity('1234.567891')).toBe('1.234,567891');
    expect(formatQuantity('25')).toBe('25');
    expect(formatDate('2026-10-28')).toBe('28 OCT 2026');
    expect(formatDate('2026-01-05')).toBe('05 ENE 2026');
    expect(formatDate('not-a-date')).toBe('not-a-date');
    expect(formatDateTime('not-a-timestamp')).toBe('not-a-timestamp');
    expect(todayIso(new Date(2026, 9, 28))).toBe('2026-10-28');
  });

  it('rounds days held to whole es-AR numbers', () => {
    expect(formatDays('237.6923076923')).toBe('238');
    expect(formatDays('30')).toBe('30');
    expect(formatDays('1234.5')).toBe('1.235');
  });
});
