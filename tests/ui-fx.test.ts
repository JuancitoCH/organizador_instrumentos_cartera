import { describe, expect, it } from 'vitest';
import type { FxRate } from '../src/domain/types';
import type { GlobalFxRate } from '../src/domain/document/types';
import { effectiveFxByPlatform, effectiveFxFor } from '../src/application/queries/fx';

const AS_OF = '2026-10-28';

function platformRate(date: string, arsPerUsd: string, platformId = 'iol'): FxRate {
  return { date, platformId, arsPerUsd, source: 'manual' };
}

function globalRate(date: string, arsPerUsd: string): GlobalFxRate {
  return { date, arsPerUsd, source: 'manual' };
}

describe('effective FX precedence', () => {
  it('lets a newer global rate beat an older platform override', () => {
    const rates = effectiveFxByPlatform(
      [platformRate('2026-10-20', '1000')],
      globalRate('2026-10-27', '1600'),
      AS_OF,
      ['iol'],
    );

    expect(rates.get('iol')).toMatchObject({
      date: '2026-10-27',
      arsPerUsd: '1600',
      platformId: 'iol',
    });
  });

  it('lets a newer platform override beat the global rate', () => {
    const rates = effectiveFxByPlatform(
      [platformRate(AS_OF, '1570')],
      globalRate('2026-10-20', '1500'),
      AS_OF,
      ['iol'],
    );

    expect(rates.get('iol')).toMatchObject({
      date: AS_OF,
      arsPerUsd: '1570',
      platformId: 'iol',
    });
  });

  it('keeps the platform override on a tie', () => {
    const rates = effectiveFxByPlatform(
      [platformRate(AS_OF, '1570')],
      globalRate(AS_OF, '1500'),
      AS_OF,
      ['iol'],
    );

    expect(rates.get('iol')?.arsPerUsd).toBe('1570');
  });

  it('falls back to the global rate without a platform override', () => {
    const rates = effectiveFxByPlatform(
      [],
      globalRate('2026-10-20', '1500'),
      AS_OF,
      ['iol'],
    );

    expect(rates.get('iol')).toMatchObject({
      arsPerUsd: '1500',
      platformId: 'iol',
    });
  });

  it('ignores every rate dated after the target date', () => {
    const rates = effectiveFxByPlatform(
      [platformRate('2026-11-01', '9999')],
      globalRate('2026-11-01', '9999'),
      AS_OF,
      ['iol'],
    );

    expect(rates.has('iol')).toBe(false);
  });

  it('reports the winning source for one platform', () => {
    const winner = effectiveFxFor(
      [platformRate('2026-10-20', '1000')],
      globalRate('2026-10-27', '1600'),
      AS_OF,
      'iol',
    );

    expect(winner?.source).toBe('global');
    expect(winner?.rate.arsPerUsd).toBe('1600');
  });
});
