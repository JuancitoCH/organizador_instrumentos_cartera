import type { Currency, Instrument, InstrumentType, QuoteBasis } from '../../domain/types';
import raw from './instrument-directory.json';

/**
 * Bundled instrument directory (D21): every symbol Data912 prices, with a name
 * when one is known, so the operation form can search by company or ticker
 * without a network call. Regenerate with `npm run build:directory`.
 */

type DirectoryPanel = NonNullable<Instrument['data912Panel']>;

/** How a symbol settles: the base series in pesos, or the MEP/cable dollar series. */
export type Settlement = 'ARS' | 'MEP' | 'CCL' | 'USD';

export interface DirectoryEntry {
  symbol: string;
  name: string;
  panel: DirectoryPanel;
  type: InstrumentType;
  currency: Currency;
  quoteBasis: QuoteBasis;
  settlement: Settlement;
  /** Symbol of the series family, so AMZN, AMZND, AMZNC and the US share group together. */
  family: string;
}

type RawRow = [string, string, string, string[], (1 | 2)?];

interface RawDirectory {
  generatedAt: string;
  panels: Record<string, DirectoryPanel>;
  aliases: Record<string, string[]>;
  entries: RawRow[];
}

const PANEL_METADATA: Record<
  'arg_cedears' | 'arg_stocks' | 'arg_bonds' | 'arg_notes' | 'usa_adrs' | 'usa_stocks',
  { type: InstrumentType; quoteBasis: QuoteBasis }
> = {
  arg_cedears: { type: 'cedear', quoteBasis: 'per_unit' },
  arg_stocks: { type: 'stock_ar', quoteBasis: 'per_unit' },
  arg_bonds: { type: 'bond', quoteBasis: 'per_100_vn' },
  arg_notes: { type: 'note', quoteBasis: 'percent_of_par' },
  usa_adrs: { type: 'stock_us', quoteBasis: 'per_unit' },
  usa_stocks: { type: 'stock_us', quoteBasis: 'per_unit' },
};

/** Display order inside a family and across equally good matches. */
const PANEL_RANK: Record<string, number> = {
  arg_cedears: 0,
  arg_stocks: 1,
  arg_bonds: 2,
  arg_notes: 3,
  usa_stocks: 4,
  usa_adrs: 5,
};
const SETTLEMENT_RANK: Record<Settlement, number> = { ARS: 0, MEP: 1, CCL: 2, USD: 3 };

export const SETTLEMENT_LABELS: Record<Settlement, string> = {
  ARS: 'en pesos',
  MEP: 'dólar MEP',
  CCL: 'dólar cable',
  USD: 'en dólares',
};

export const DIRECTORY_KIND_LABELS: Partial<Record<DirectoryPanel, string>> = {
  arg_cedears: 'CEDEAR',
  arg_stocks: 'Acción argentina',
  arg_bonds: 'Bono',
  arg_notes: 'Letra',
  usa_stocks: 'Acción EE.UU.',
  usa_adrs: 'ADR EE.UU.',
};

const directory = raw as unknown as RawDirectory;

export const DIRECTORY_GENERATED_AT = directory.generatedAt;

interface Indexed {
  entry: DirectoryEntry;
  symbolKey: string;
  nameKey: string;
  words: string[];
  aliasKeys: string[];
  order: number;
}

/** Lowercase, no accents, letters and digits only: "Mercado Libre" → "mercadolibre". */
export function searchKey(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

function settlementOf(symbol: string): Settlement {
  return symbol.endsWith('D') ? 'MEP' : 'CCL';
}

let cache: { list: Indexed[]; bySymbol: Map<string, DirectoryEntry> } | null = null;

function build(): { list: Indexed[]; bySymbol: Map<string, DirectoryEntry> } {
  if (cache) return cache;
  const list: Indexed[] = [];
  const bySymbol = new Map<string, DirectoryEntry>();

  for (const [symbol, code, name, variants, usListing] of directory.entries) {
    const panel = directory.panels[code];
    if (panel === undefined || !(panel in PANEL_METADATA)) continue;
    const meta = PANEL_METADATA[panel as keyof typeof PANEL_METADATA];
    const usd = panel === 'usa_adrs';
    const family: DirectoryEntry[] = [
      {
        symbol,
        name,
        panel,
        ...meta,
        currency: usd ? 'USD' : 'ARS',
        settlement: usd ? 'USD' : 'ARS',
        family: symbol,
      },
      ...variants.map((variant): DirectoryEntry => ({
        symbol: variant,
        name,
        panel,
        ...meta,
        currency: 'USD',
        settlement: settlementOf(variant),
        family: symbol,
      })),
    ];
    if (usListing !== undefined) {
      const usPanel = usListing === 2 ? 'usa_adrs' : 'usa_stocks';
      family.push({
        symbol,
        name,
        panel: usPanel,
        ...PANEL_METADATA[usPanel],
        currency: 'USD',
        settlement: 'USD',
        family: symbol,
      });
    }

    const nameKey = searchKey(name);
    const words = name
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter(Boolean);
    const aliasKeys = (directory.aliases[symbol] ?? []).map(searchKey);

    for (const entry of family) {
      list.push({
        entry,
        symbolKey: searchKey(entry.symbol),
        nameKey,
        words,
        aliasKeys,
        order: PANEL_RANK[entry.panel]! * 10 + SETTLEMENT_RANK[entry.settlement],
      });
      // Local panels win a symbol clash (AMZN is the CEDEAR; the US share is a search result).
      if (!bySymbol.has(entry.symbol)) bySymbol.set(entry.symbol, entry);
    }
  }

  cache = { list, bySymbol };
  return cache;
}

/** Exact symbol lookup, case-insensitive. Local series win over the US share. */
export function findInstrument(symbol: string): DirectoryEntry | undefined {
  return build().bySymbol.get(symbol.trim().toUpperCase());
}

/** How many symbols the directory offers (for the form's hint). */
export function directorySize(): number {
  return build().bySymbol.size;
}

function score(item: Indexed, query: string, queryWords: string[]): number | null {
  if (item.symbolKey === query) return 0;
  if (item.symbolKey.startsWith(query)) return 1;
  if (item.nameKey !== '') {
    const allWordsMatch = queryWords.every((word) => item.words.some((candidate) => candidate.startsWith(word)));
    if (allWordsMatch) return 2;
    if (query.length >= 4 && item.nameKey.includes(query)) return 3;
  }
  if (query.length >= 4 && item.aliasKeys.some((alias) => alias.startsWith(query) || alias.includes(query))) {
    return 3;
  }
  return null;
}

/**
 * Ranked search by ticker or name: exact ticker, ticker prefix, name words,
 * then name/alias substring. A family stays together in a fixed order:
 * CEDEAR in pesos, MEP, cable, then the US share.
 */
export function searchInstruments(query: string, limit = 12): DirectoryEntry[] {
  const key = searchKey(query);
  if (key === '') return [];
  const queryWords = query
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);

  const matches: { item: Indexed; score: number }[] = [];
  for (const item of build().list) {
    const value = score(item, key, queryWords);
    if (value !== null) matches.push({ item, score: value });
  }

  // A family ranks by its best member, so "amzn" keeps AMZND next to AMZN.
  const familyBest = new Map<string, number>();
  for (const { item, score: value } of matches) {
    const best = familyBest.get(item.entry.family);
    if (best === undefined || value < best) familyBest.set(item.entry.family, value);
  }

  return matches
    .sort((left, right) => {
      const familyDelta =
        familyBest.get(left.item.entry.family)! - familyBest.get(right.item.entry.family)!;
      if (familyDelta !== 0) return familyDelta;
      const lengthDelta = left.item.entry.family.length - right.item.entry.family.length;
      if (lengthDelta !== 0) return lengthDelta;
      const familyName = left.item.entry.family.localeCompare(right.item.entry.family);
      if (familyName !== 0) return familyName;
      return left.item.order - right.item.order;
    })
    .slice(0, limit)
    .map(({ item }) => item.entry);
}
