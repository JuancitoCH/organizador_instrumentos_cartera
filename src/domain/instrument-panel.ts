import type { Instrument } from './types';

/** Panel used to refresh an instrument, either stored or inferred from its type. */
export function data912PanelFor(
  instrument: Pick<Instrument, 'type' | 'data912Panel'>,
): NonNullable<Instrument['data912Panel']> | null {
  if (instrument.data912Panel !== undefined) return instrument.data912Panel;

  switch (instrument.type) {
    case 'cedear': return 'arg_cedears';
    case 'stock_ar': return 'arg_stocks';
    case 'bond': return 'arg_bonds';
    case 'note': return 'arg_notes';
    default: return null;
  }
}
