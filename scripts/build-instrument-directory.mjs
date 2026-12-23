#!/usr/bin/env node
// Builds src/application/instruments/instrument-directory.json: every symbol the app can price,
// with a human name when one is known, so the operation form can search
// "amazon" and offer AMZN, AMZND, AMZNC and the US share.
//
// Sources (public, no key):
// - Data912 live panels: which symbols trade and in which panel.
// - Nasdaq Trader symbol directory: legal names of US-listed securities.
// - scripts/directory-curated.mjs: Argentine equities, bonds, Brazilian CEDEARs.
//
// Usage: npm run build:directory   (review the diff before committing)

import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import {
  ALIASES,
  AR_BONDS,
  AR_STOCKS,
  BOND_FAMILIES,
  CEDEAR_NAMES,
  NOTE_FAMILIES,
  VARIANT_BASES,
} from './directory-curated.mjs';

const OUT = fileURLToPath(new URL('../src/application/instruments/instrument-directory.json', import.meta.url));
const DATA912 = 'https://data912.com/live/';
const NASDAQ = [
  'https://www.nasdaqtrader.com/dynamic/SymDir/nasdaqlisted.txt',
  'https://www.nasdaqtrader.com/dynamic/SymDir/otherlisted.txt',
];
/** Panel code in the JSON → Data912 panel. Keep in sync with src/application/instruments/directory.ts. */
const PANELS = { c: 'arg_cedears', s: 'arg_stocks', b: 'arg_bonds', n: 'arg_notes', a: 'usa_adrs' };

async function get(url, kind) {
  const response = await fetch(url, { headers: { 'User-Agent': 'cartera-directory-builder' } });
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return kind === 'json' ? response.json() : response.text();
}

async function symbols(panel) {
  const rows = await get(DATA912 + panel, 'json');
  if (!Array.isArray(rows)) throw new Error(`${panel}: not an array`);
  return [...new Set(rows.map((row) => String(row.symbol ?? '').trim().toUpperCase()).filter(Boolean))];
}

function cleanUsName(raw) {
  let name = raw.split(' - ')[0];
  name = name
    .replace(/\b(American Depositary Shares?|Depositary Shares?|Ordinary Shares?|Common Shares?|Common Stock|Class [A-C]( Common| Ordinary| Subordinate Voting)?( Shares?| Stock)?|Sponsored ADR|ADR|Each Representing.*)\b.*$/i, '')
    .replace(/\s+New\s*$/i, '')
    .replace(/[,\s]+(S\.A\.B\. de C\.V\.|S\.A\. de C\.V\.|Sociedad An[oó]nima)\s*$/i, '')
    .replace(/[,\s]+(Inc\.?|Incorporated|Corp\.?|Corporation|Co\.|Company|Ltd\.?|Limited|plc|PLC|N\.V\.|S\.A\.|SA|AG|SE|Holdings? Inc\.?)\s*$/i, '')
    .replace(/\s*\((The|DE|Holding Company)\)\s*$/i, '')
    .replace(/[,\s]+$/, '')
    .replace(/\s*&$/, ' & Co.')
    .trim();
  return name;
}

async function usNames() {
  const names = new Map();
  for (const url of NASDAQ) {
    const lines = (await get(url, 'text')).split(/\r?\n/).slice(1);
    for (const line of lines) {
      const [symbol, name, , , , , testIssue] = line.split('|');
      if (!symbol || !name || symbol.startsWith('File Creation')) continue;
      if (url.includes('nasdaqlisted') ? line.split('|')[3] === 'Y' : testIssue === 'Y') continue;
      const clean = cleanUsName(name);
      if (clean === '') continue;
      names.set(symbol, clean);
      names.set(symbol.replace(/[.$-]/g, ''), names.get(symbol.replace(/[.$-]/g, '')) ?? clean);
    }
  }
  return names;
}

/** Splits a panel into base symbols plus their MEP (D) and cable (C) series. */
function groupVariants(list) {
  const all = new Set(list);
  const bases = new Map();
  const variantOf = (symbol) => {
    // "BA.C" is Bank of America (it has BA.CC/BA.CD); "CAR.D" is a series of CAR.
    const dotted = symbol.match(/^(.+)\.([DC])$/);
    if (dotted && !all.has(`${symbol}C`) && !all.has(`${symbol}D`) && all.has(dotted[1])) {
      return [dotted[1], dotted[2]];
    }
    const suffix = symbol.at(-1);
    if (suffix !== 'D' && suffix !== 'C') return null;
    const stem = symbol.slice(0, -1);
    // "BAC" is Bank of America, not Boeing cable: a symbol with its own series is a base.
    if (all.has(`${symbol}D`) || all.has(`${symbol}C`)) return null;
    const base = VARIANT_BASES[stem] ?? stem;
    return all.has(base) ? [base, suffix] : null;
  };
  for (const symbol of list) if (variantOf(symbol) === null) bases.set(symbol, []);
  for (const symbol of list) {
    const variant = variantOf(symbol);
    // Store the real symbol: "B.D" and "PETRD" are not base + suffix.
    if (variant) bases.get(variant[0])?.push(symbol);
  }
  for (const variants of bases.values()) variants.sort();
  return bases;
}

const familyName = (symbol, families) =>
  families.find(([pattern]) => (typeof pattern === 'string' ? symbol.startsWith(pattern) : pattern.test(symbol)))?.[1] ?? '';

async function main() {
  const [cedears, stocks, bonds, notes, adrs, usaStocks, names] = await Promise.all([
    symbols('arg_cedears'),
    symbols('arg_stocks'),
    symbols('arg_bonds'),
    symbols('arg_notes'),
    symbols('usa_adrs'),
    symbols('usa_stocks'),
    usNames(),
  ]);
  const usStockSet = new Set(usaStocks);
  const adrSet = new Set(adrs);
  const entries = [];
  const unnamed = [];

  // Row: [symbol, panel code, name, MEP/cable series symbols, US listing: 1 share, 2 ADR].
  const push = (code, symbol, name, variants, usListing = 0) => {
    if (name === '' && code !== 'b' && code !== 'n') unnamed.push(symbol);
    const row = [symbol, code, name, variants];
    if (usListing !== 0) row.push(usListing);
    entries.push(row);
  };

  for (const [symbol, variants] of groupVariants(cedears)) {
    const name = CEDEAR_NAMES[symbol] ?? names.get(symbol) ?? '';
    // The underlying also trades in Data912's US panel: offer the share itself.
    push('c', symbol, name, variants, usStockSet.has(symbol) ? 1 : 0);
  }
  for (const [symbol, variants] of groupVariants(stocks)) {
    // GGAL, BMA, SUPV… also trade in New York as ADRs under the same symbol.
    push('s', symbol, AR_STOCKS[symbol] ?? '', variants, adrSet.has(symbol) ? 2 : 0);
  }
  for (const [symbol, variants] of groupVariants(bonds)) {
    push('b', symbol, AR_BONDS[symbol] ?? familyName(symbol, BOND_FAMILIES), variants);
  }
  for (const [symbol, variants] of groupVariants(notes)) {
    push('n', symbol, familyName(symbol, NOTE_FAMILIES), variants);
  }
  const listed = new Set(entries.map(([symbol]) => symbol));
  for (const symbol of adrs) {
    if (listed.has(symbol)) continue;
    push('a', symbol, names.get(symbol) ?? '', []);
  }

  entries.sort((left, right) => left[0].localeCompare(right[0]));
  const directory = {
    generatedAt: new Date().toISOString().slice(0, 10),
    sources: ['data912.com/live', 'nasdaqtrader.com SymbolDirectory', 'scripts/directory-curated.mjs'],
    panels: PANELS,
    aliases: ALIASES,
    entries,
  };
  await writeFile(OUT, `${JSON.stringify(directory)}\n`, 'utf8');

  const bytes = Buffer.byteLength(JSON.stringify(directory));
  console.log(`${entries.length} base symbols, ${bytes} bytes → ${OUT}`);
  console.log(`without a name (${unnamed.length}): ${unnamed.join(' ')}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
