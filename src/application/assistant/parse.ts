import Decimal from 'decimal.js';
import {
  findInstrument,
  searchInstruments,
  searchKey,
  type DirectoryEntry,
  type Settlement,
} from '../instruments/directory';

/**
 * Rule-based parser for one Spanish (es-AR) sentence describing an operation,
 * e.g. "compré 10 Amazon en dólares MEP a 1,85 ayer en Balanz". Pure and
 * DOM-free: it never throws, and whatever it cannot read comes back as null
 * plus an entry in `missing`, so the form can ask for it.
 */

export interface PhraseContext {
  /** ISO yyyy-mm-dd, used for relative dates. */
  today: string;
  platforms: { id: string; name: string }[];
  instruments: PhraseInstrument[];
  /** Platform of the user's latest operation: the default for a buy that names none. */
  recentPlatformId?: string | null;
}

export interface PhraseInstrument {
  id: string;
  ticker: string;
  name: string;
  currency?: 'ARS' | 'USD';
  /** Open quantity per platform, decimal strings. */
  holdings?: { platformId: string; quantity: string }[];
}

export type ParsedPlatform = { kind: 'existing'; id: string } | { kind: 'new'; name: string };

export type ParsedInstrument =
  | { kind: 'existing'; id: string; ticker: string }
  | { kind: 'directory'; entry: DirectoryEntry };

export type MissingField = 'side' | 'quantity' | 'instrument' | 'platform' | 'price' | 'date';

export interface ParsedOperation {
  side: 'buy' | 'sell' | null;
  quantity: string | null;
  price: string | null;
  priceCurrency: 'ARS' | 'USD' | null;
  series: Settlement | null;
  date: string | null;
  platform: ParsedPlatform | null;
  /** Where the platform came from: spoken, the only holding, the only platform, or the latest operation. */
  platformSource: 'said' | 'holding' | 'only' | 'recent' | null;
  instrument: ParsedInstrument | null;
  alternatives: DirectoryEntry[];
  fees: string | null;
  /** A whole-operation amount ("por 100.000", "$100.000 de AL30"): never a quantity or unit price. */
  total: string | null;
  /** Set when the stated price currency disagrees with the chosen instrument's; price is then null. */
  priceConflict: { stated: 'ARS' | 'USD'; instrument: 'ARS' | 'USD' } | null;
  /** The phrase talks about a mutual fund (FCI), which phrases do not resolve yet. */
  fciHint: boolean;
  /** "Vendí todo X": the whole position. Quantity is filled only when the holding is known. */
  quantityAll: boolean;
  missing: MissingField[];
}

// ---------------------------------------------------------------------------
// Text helpers
// ---------------------------------------------------------------------------

function stripAccents(text: string): string {
  return text.normalize('NFD').replace(/[̀-ͯ]/g, '');
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Mutable working copy: `r` keeps case (accents stripped), `n` is lowercase. Same length. */
interface Work {
  r: string;
  n: string;
}

function blank(work: Work, start: number, end: number): void {
  const spaces = ' '.repeat(end - start);
  work.r = work.r.slice(0, start) + spaces + work.r.slice(end);
  work.n = work.n.slice(0, start) + spaces + work.n.slice(end);
}

/** Runs `re` on the working text, blanks the first match and returns it. */
function take(work: Work, re: RegExp): RegExpExecArray | null {
  const match = re.exec(work.n);
  if (match === null) return null;
  blank(work, match.index, match.index + match[0].length);
  return match;
}

const NUM = String.raw`\d+(?:[.,]\d+)*`;

/** es-AR number: "." groups thousands (exactly 3 digits, no comma), "," is the decimal mark. */
function parseNumber(raw: string): string | null {
  let text = raw;
  if (text.includes(',')) {
    text = text.replace(/\./g, '').replace(',', '.');
  } else if (/^[1-9]\d{0,2}(\.\d{3})+$/.test(text)) {
    text = text.replace(/\./g, '');
  }
  return decimalString(text);
}

function decimalString(text: string): string | null {
  try {
    const value = new Decimal(text);
    if (!value.isFinite() || value.isNegative()) return null;
    return value.toFixed();
  } catch {
    return null;
  }
}

function positive(value: string | null): string | null {
  return value !== null && new Decimal(value).gt(0) ? value : null;
}

// ---------------------------------------------------------------------------
// Dates
// ---------------------------------------------------------------------------

const MONTHS: Record<string, number> = {
  enero: 1, ene: 1, febrero: 2, feb: 2, marzo: 3, mar: 3, abril: 4, abr: 4, mayo: 5, may: 5,
  junio: 6, jun: 6, julio: 7, jul: 7, agosto: 8, ago: 8, septiembre: 9, setiembre: 9, sept: 9,
  sep: 9, set: 9, octubre: 10, oct: 10, noviembre: 11, nov: 11, diciembre: 12, dic: 12,
};

const WEEKDAYS: Record<string, number> = {
  domingo: 0, lunes: 1, martes: 2, miercoles: 3, jueves: 4, viernes: 5, sabado: 6,
};

function pad(value: number, width = 2): string {
  return String(value).padStart(width, '0');
}

function toIso(year: number, month: number, day: number): string | null {
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return `${pad(year, 4)}-${pad(month)}-${pad(day)}`;
}

function parseIso(iso: string): { year: number; month: number; day: number } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (match === null) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  return toIso(year, month, day) === null ? null : { year, month, day };
}

function addDays(iso: string, delta: number): string {
  const parts = parseIso(iso)!;
  const date = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + delta));
  return toIso(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate())!;
}

function dayOfWeek(iso: string): number {
  const parts = parseIso(iso)!;
  return new Date(Date.UTC(parts.year, parts.month - 1, parts.day)).getUTCDay();
}

/** A day/month without year: this year, or last year when that would be in the future. */
function resolveYear(today: string, month: number, day: number): string | null {
  const year = parseIso(today)!.year;
  const candidate = toIso(year, month, day);
  if (candidate === null) return null;
  return candidate > today ? toIso(year - 1, month, day) : candidate;
}

function fullYear(raw: string): number {
  const value = Number(raw);
  return raw.length <= 2 ? 2000 + value : value;
}

interface DateResult {
  /** True when the phrase contained something date-like. */
  found: boolean;
  iso: string | null;
}

/** Consumes the date expression from the work text. */
function extractDate(work: Work, today: string): DateResult {
  const monthNames = Object.keys(MONTHS).join('|');

  let match = take(work, /\bhace\s+(\d+|[a-z]+)\s+(dias?|semanas?)\b/);
  if (match) {
    const raw = match[1]!;
    const count = /^\d+$/.test(raw) ? Number(raw) : NUMBER_WORDS[raw];
    if (count === undefined || count > 3650) return { found: true, iso: null };
    return { found: true, iso: addDays(today, -count * (match[2]!.startsWith('s') ? 7 : 1)) };
  }

  match = take(work, /\b(?:antes\s+de\s+ayer|ante\s*ayer|anteayer)\b/);
  if (match) return { found: true, iso: addDays(today, -2) };
  match = take(work, /\bayer\b/);
  if (match) return { found: true, iso: addDays(today, -1) };
  match = take(work, /\bhoy\b/);
  if (match) return { found: true, iso: today };

  match = take(
    work,
    new RegExp(String.raw`(?:\bel\s+)?\b(\d{1,2})\s+de\s+(${monthNames})(?:\s+(?:de(?:l)?\s+)?(\d{4}))?\b`),
  );
  if (match) {
    const day = Number(match[1]);
    const month = MONTHS[match[2]!]!;
    const iso =
      match[3] !== undefined ? toIso(Number(match[3]), month, day) : resolveYear(today, month, day);
    return { found: true, iso };
  }

  match = take(work, /(?:\bel\s+)?(?<![\d/])\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2}|\d{4}))?(?![\d/])/);
  if (match) {
    const day = Number(match[1]);
    const month = Number(match[2]);
    const iso =
      match[3] !== undefined ? toIso(fullYear(match[3]), month, day) : resolveYear(today, month, day);
    return { found: true, iso };
  }

  match = take(
    work,
    /(?:\b(?:el|este)\s+)?(?:\bpasado\s+)?\b(lunes|martes|miercoles|jueves|viernes|sabado|domingo)\b/,
  );
  if (match) {
    // Operations are reported in the past: the most recent such day strictly before today.
    const delta = (dayOfWeek(today) - WEEKDAYS[match[1]!]! + 7) % 7 || 7;
    return { found: true, iso: addDays(today, -delta) };
  }

  // Something date-like is left that no rule understood: report it, never default to today.
  const longMonths = Object.keys(MONTHS).filter((name) => name.length >= 4).join('|');
  if (
    /\bhace\b/.test(work.n) ||
    new RegExp(String.raw`\b(?:${longMonths})\b`).test(work.n) ||
    /(?<![\d/])\d{1,2}\/(?!\d)/.test(work.n)
  ) {
    return { found: true, iso: null };
  }

  return { found: false, iso: null };
}

// ---------------------------------------------------------------------------
// Numbers in words
// ---------------------------------------------------------------------------

const NUMBER_WORDS: Record<string, number> = {
  cero: 0, uno: 1, un: 1, una: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7,
  ocho: 8, nueve: 9, diez: 10, once: 11, doce: 12, trece: 13, catorce: 14, quince: 15,
  dieciseis: 16, diecisiete: 17, dieciocho: 18, diecinueve: 19, veinte: 20, veintiuno: 21,
  veintiun: 21, veintidos: 22, veintitres: 23, veinticuatro: 24, veinticinco: 25, veintiseis: 26,
  veintisiete: 27, veintiocho: 28, veintinueve: 29, treinta: 30, cuarenta: 40, cincuenta: 50,
  sesenta: 60, setenta: 70, ochenta: 80, noventa: 90, cien: 100, ciento: 100, doscientos: 200,
  trescientos: 300, cuatrocientos: 400, quinientos: 500, seiscientos: 600, setecientos: 700,
  ochocientos: 800, novecientos: 900, doscientas: 200, trescientas: 300, cuatrocientas: 400,
  quinientas: 500, seiscientas: 600, setecientas: 700, ochocientas: 800, novecientas: 900,
};
const MULTIPLIERS: Record<string, number> = { mil: 1000, millon: 1_000_000, millones: 1_000_000 };

const QUANTITY_UNITS = new Set([
  'accion', 'acciones', 'cedear', 'cedears', 'nominal', 'nominales', 'vn', 'cuotaparte',
  'cuotapartes', 'unidad', 'unidades', 'papel', 'papeles', 'titulo', 'titulos',
]);

interface QuantityCandidate {
  start: number;
  end: number;
  value: Decimal;
  unitAfter: boolean;
  weak: boolean;
}

function tokenize(text: string): { text: string; start: number; end: number }[] {
  const tokens: { text: string; start: number; end: number }[] = [];
  for (const match of text.matchAll(/[a-z0-9]+(?:[.,][a-z0-9]+)*/g)) {
    tokens.push({ text: match[0], start: match.index, end: match.index + match[0].length });
  }
  return tokens;
}

function findQuantityCandidates(n: string): QuantityCandidate[] {
  const tokens = tokenize(n);
  const candidates: QuantityCandidate[] = [];
  const isDigit = (text: string) => /^\d+(?:[.,]\d+)*$/.test(text);
  const isWord = (text: string) => text in NUMBER_WORDS || text in MULTIPLIERS;
  const adjacent = (a: number, b: number) =>
    b < tokens.length && /^\s+$/.test(n.slice(tokens[a]!.end, tokens[b]!.start));

  let index = 0;
  while (index < tokens.length) {
    const first = tokens[index]!;
    const digitStart = isDigit(first.text);
    if (!digitStart && !isWord(first.text)) {
      index += 1;
      continue;
    }

    let total = new Decimal(0);
    let current = new Decimal(0);
    let last = index;
    let count = 0;

    const apply = (text: string): boolean => {
      if (isDigit(text)) {
        const parsed = parseNumber(text);
        if (parsed === null) return false;
        current = current.plus(parsed);
      } else if (text in MULTIPLIERS) {
        const base = current.isZero() ? new Decimal(1) : current;
        total = total.plus(base.times(MULTIPLIERS[text]!));
        current = new Decimal(0);
      } else {
        current = current.plus(NUMBER_WORDS[text]!);
      }
      count += 1;
      return true;
    };

    if (!apply(first.text)) {
      index += 1;
      continue;
    }

    for (;;) {
      const next = last + 1;
      if (!adjacent(last, next)) break;
      const text = tokens[next]!.text;
      const prev = tokens[last]!.text;
      // A digit start only continues into "mil"/"millones" ("3 mil quinientos").
      if (digitStart && last === index && !(text in MULTIPLIERS)) break;
      if (isWord(text) && !isDigit(prev) || (isWord(text) && text in MULTIPLIERS)) {
        apply(text);
        last = next;
        continue;
      }
      // "treinta y cinco"
      if (
        text === 'y' &&
        !digitStart &&
        prev in NUMBER_WORDS &&
        NUMBER_WORDS[prev]! >= 30 &&
        NUMBER_WORDS[prev]! < 100 &&
        NUMBER_WORDS[prev]! % 10 === 0 &&
        adjacent(next, next + 1) &&
        tokens[next + 1]!.text in NUMBER_WORDS &&
        NUMBER_WORDS[tokens[next + 1]!.text]! >= 1 &&
        NUMBER_WORDS[tokens[next + 1]!.text]! <= 9
      ) {
        apply(tokens[next + 1]!.text);
        last = next + 1;
        continue;
      }
      break;
    }

    const after = last + 1 < tokens.length ? tokens[last + 1]! : null;
    const unitAfter =
      after !== null &&
      adjacent(last, last + 1) &&
      QUANTITY_UNITS.has(after.text);
    const weak = count === 1 && ['un', 'una', 'uno'].includes(first.text);
    candidates.push({
      start: first.start,
      end: tokens[last]!.end,
      value: total.plus(current),
      unitAfter,
      weak,
    });
    index = last + 1;
  }
  return candidates;
}


// ---------------------------------------------------------------------------
// Spoken tickers
// ---------------------------------------------------------------------------

/** Spanish letter names a recognizer may write instead of the letter. */
const LETTER_NAMES: Record<string, string> = {
  ge: 'g', de: 'd', equis: 'x', te: 't', ele: 'l', efe: 'f', ese: 's', pe: 'p', erre: 'r',
  ene: 'n', eme: 'm', be: 'b', ce: 'c', ve: 'v', uve: 'v', ye: 'y', jota: 'j', ka: 'k',
  zeta: 'z', hache: 'h',
};

/** Words that never start a spoken-ticker run ("a" may, but only followed by single letters). */
const RUN_STOPWORDS = new Set(['y', 'o', 'e', 'u']);

/**
 * One piece of a spoken ticker. Only the first piece may be a multi-letter word; later pieces
 * are single letters or letter names. "de" is the letter d only right after a single letter
 * or a letter name ("ge de 35"), never after a word ("ggal de ayer").
 */
function letterPiece(text: string, first: boolean, prevSimple: boolean): string | null {
  if (text === 'de') return !first && prevSimple ? 'd' : null;
  if (first && RUN_STOPWORDS.has(text)) return null;
  if (text in LETTER_NAMES) return LETTER_NAMES[text]!;
  if (text in NUMBER_WORDS || text in MULTIPLIERS) return null;
  if (first) return /^[a-z]{1,4}$/.test(text) ? text : null;
  return /^[a-z]$/.test(text) ? text : null;
}

/** A 1-2 digit number (digits or words) starting at token `index`; null when absent. */
function spokenNumber(
  tokens: { text: string; start: number; end: number }[],
  index: number,
  text: string,
): { value: number; last: number } | null {
  const token = tokens[index];
  if (token === undefined) return null;
  let value: number;
  let last = index;
  if (/^\d{1,2}$/.test(token.text)) {
    value = Number(token.text);
  } else if (token.text in NUMBER_WORDS && token.text !== 'un' && token.text !== 'una') {
    value = NUMBER_WORDS[token.text]!;
    if (value >= 100) return null;
    const unit = tokens[index + 2];
    const gap = (a: number, b: number) => /^\s+$/.test(text.slice(tokens[a]!.end, tokens[b]!.start));
    if (
      value >= 30 && value % 10 === 0 && tokens[index + 1]?.text === 'y' && unit !== undefined &&
      unit.text in NUMBER_WORDS && NUMBER_WORDS[unit.text]! >= 1 && NUMBER_WORDS[unit.text]! <= 9 &&
      gap(index, index + 1) && gap(index + 1, index + 2)
    ) {
      value += NUMBER_WORDS[unit.text]!;
      last = index + 2;
    }
  } else {
    return null;
  }
  // A day of a date ("30 de marzo", "30/03") is not a bond number.
  const rest = text.slice(tokens[last]!.end);
  const months = Object.keys(MONTHS).join('|');
  if (/^\//.test(rest) || new RegExp(String.raw`^\s+de\s+(?:${months})\b`).test(rest)) return null;
  return { value, last };
}

/**
 * Speech recognizers write tickers as words or letters ("al 30", "g g a l", "ge de treinta y
 * cinco"). Rewrites such runs into the ticker, only when the result is a portfolio or directory ticker.
 */
function normalizeSpokenTickers(work: Work, context: PhraseContext): void {
  const portfolio = new Set(context.instruments.map((item) => item.ticker.toUpperCase()));
  const text = work.n;
  const tokens = tokenize(text);
  const adjacent = (a: number, b: number) =>
    b < tokens.length && /^\s+$/.test(text.slice(tokens[a]!.end, tokens[b]!.start));
  const edits: { start: number; end: number; ticker: string }[] = [];
  const isKnown = (ticker: string) => portfolio.has(ticker) || findInstrument(ticker) !== undefined;
  const exactTokens = tokens.map((token) => isKnown(token.text.toUpperCase()));

  let index = 0;
  while (index < tokens.length) {
    const letters: string[] = [];
    let prevSimple = false;
    for (let j = index; j < tokens.length && letters.length < 5; j += 1) {
      if (j > index && !adjacent(j - 1, j)) break;
      // A first token that is already a known ticker is never extended.
      if (j > index && letters.length === 1 && exactTokens[index] && !(tokens[index]!.text in LETTER_NAMES)) break;
      const raw = tokens[j]!.text;
      const piece = letterPiece(raw, j === index, prevSimple);
      if (piece === null) break;
      prevSimple = raw.length === 1 || raw in LETTER_NAMES;
      letters.push(piece);
    }
    let pick: { ticker: string; last: number } | null = null;
    for (let count = letters.length; count >= 1 && pick === null; count -= 1) {
      const joined = letters.slice(0, count).join('');
      if (joined.length > 6) continue;
      const lastLetter = index + count - 1;
      const options: { ticker: string; last: number }[] = [];
      if (adjacent(lastLetter, lastLetter + 1)) {
        const number = spokenNumber(tokens, lastLetter + 1, text);
        if (number !== null && !(count === 1 && joined === 'a')) {
          options.push({ ticker: `${joined}${number.value}`.toUpperCase(), last: number.last });
        }
      }
      if (count >= 2) options.push({ ticker: joined.toUpperCase(), last: lastLetter });
      // Another exact ticker outside the rewritten run wins over any rewrite.
      const free = options.filter(
        (option) => !exactTokens.some((known, at) => known && (at < index || at > option.last)),
      );
      const hit =
        free.find((option) => portfolio.has(option.ticker)) ??
        free.find((option) => findInstrument(option.ticker) !== undefined);
      if (hit !== undefined) pick = hit;
    }
    if (pick === null) {
      index += 1;
      continue;
    }
    edits.push({ start: tokens[index]!.start, end: tokens[pick.last]!.end, ticker: pick.ticker });
    index = pick.last + 1;
  }

  for (const edit of edits.reverse()) {
    work.r = work.r.slice(0, edit.start) + edit.ticker + work.r.slice(edit.end);
    work.n = work.n.slice(0, edit.start) + edit.ticker.toLowerCase() + work.n.slice(edit.end);
  }
}

// ---------------------------------------------------------------------------
// Platforms
// ---------------------------------------------------------------------------

interface Broker {
  name: string;
  aliases: string[];
  /** Also a stock/bank name: only a platform after a preposition and when an instrument remains. */
  ambiguous?: boolean;
}

const BROKERS: Broker[] = [
  { name: 'InvertirOnline', aliases: ['invertironline', 'invertir online', 'iol'] },
  { name: 'Bull Market', aliases: ['bull market', 'bullmarket', 'bull'] },
  { name: 'Balanz', aliases: ['balanz'] },
  { name: 'Cocos', aliases: ['cocos capital', 'cocos'] },
  { name: 'PPI', aliases: ['ppi', 'portfolio personal', 'portfolio personal inversiones'] },
  { name: 'Allaria', aliases: ['allaria'] },
  { name: 'Santander', aliases: ['santander'], ambiguous: true },
  { name: 'Galicia', aliases: ['galicia', 'banco galicia'], ambiguous: true },
  { name: 'BBVA', aliases: ['bbva'], ambiguous: true },
  { name: 'Macro', aliases: ['banco macro', 'macro'], ambiguous: true },
  { name: 'Mercado Pago', aliases: ['mercado pago', 'mercadopago'] },
  { name: 'Lemon', aliases: ['lemon cash', 'lemon'] },
  { name: 'Belo', aliases: ['belo'] },
  { name: 'Schwab', aliases: ['charles schwab', 'schwab'] },
];

/** Known spoken aliases of a platform name (e.g. "InvertirOnline" -> "iol"); empty when unknown. */
export function platformAliasesFor(name: string): string[] {
  const key = searchKey(name);
  const broker = BROKERS.find(
    (b) => searchKey(b.name) === key || b.aliases.some((alias) => searchKey(alias) === key),
  );
  return broker?.aliases ?? [];
}

const PLATFORM_PREPOSITIONS = String.raw`(?:en|por|desde|con|via|a\s+traves\s+de|mediante)`;

function aliasRegex(alias: string, prepositionRequired: boolean): RegExp {
  const body = escapeRegExp(alias).replace(/\s+/g, String.raw`\s+`);
  return prepositionRequired
    ? new RegExp(String.raw`\b${PLATFORM_PREPOSITIONS}\s+${body}\b`)
    : new RegExp(String.raw`(?:\b${PLATFORM_PREPOSITIONS}\s+)?\b${body}\b`);
}

interface PlatformCandidate {
  platform: ParsedPlatform;
  regex: RegExp;
  length: number;
  ambiguous: boolean;
}

function platformCandidates(context: PhraseContext): PlatformCandidate[] {
  const list: PlatformCandidate[] = [];
  for (const configured of context.platforms) {
    const name = stripAccents(configured.name).toLowerCase().trim();
    if (name === '') continue;
    const key = searchKey(configured.name);
    const broker = BROKERS.find(
      (b) => searchKey(b.name) === key || b.aliases.some((alias) => searchKey(alias) === key),
    );
    const aliases = new Set([name, ...(broker?.aliases ?? [])]);
    const ambiguous = broker?.ambiguous === true;
    for (const alias of aliases) {
      list.push({
        platform: { kind: 'existing', id: configured.id },
        regex: aliasRegex(alias, ambiguous),
        length: alias.length,
        ambiguous,
      });
    }
  }
  for (const broker of BROKERS) {
    for (const alias of broker.aliases) {
      list.push({
        platform: { kind: 'new', name: broker.name },
        regex: aliasRegex(alias, true),
        length: alias.length - 0.5, // configured platforms win a tie
        ambiguous: broker.ambiguous === true,
      });
    }
  }
  return list.sort((a, b) => b.length - a.length);
}

/** Finds the best platform among candidates of one ambiguity class and blanks it. */
function extractPlatform(
  work: Work,
  candidates: PlatformCandidate[],
  ambiguous: boolean,
  accept: () => boolean,
): ParsedPlatform | null {
  for (const candidate of candidates) {
    if (candidate.ambiguous !== ambiguous) continue;
    const match = candidate.regex.exec(work.n);
    if (match === null) continue;
    const saved = { ...work };
    blank(work, match.index, match.index + match[0].length);
    if (accept()) return candidate.platform;
    work.r = saved.r;
    work.n = saved.n;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Instrument
// ---------------------------------------------------------------------------

const FILLERS = new Set([
  'de', 'del', 'la', 'las', 'los', 'el', 'lo', 'un', 'una', 'uno', 'unos', 'unas', 'al', 'a',
  'en', 'por', 'con', 'y', 'e', 'o', 'para', 'mi', 'me', 'que', 'tal', 'hola', 'buenas',
  'buen', 'dia', 'quiero', 'queria', 'necesito', 'favor', 'gracias', 'ok', 'dale', 'bueno',
  'acciones', 'accion', 'cedears', 'cedear', 'nominales', 'nominal', 'vn', 'cuotapartes',
  'cuotaparte', 'unidades', 'unidad', 'papeles', 'papel', 'titulos', 'titulo', 'operacion',
  'registrar', 'registro', 'agregar', 'cargar', 'carga', 'cada', 'precio', 'comision',
  'comisiones', 'pesos', 'peso', 'dolares', 'dolar', 'usd', 'ars', 'ayer', 'hoy', 'mas', 'se',
  'lo', 'les', 'su', 'sus', 'cotizacion', 'valor', 'mediante', 'via', 'desde', 'este', 'esta',
  'pasado', 'pasada', 'cuando', 'si', 'no', 'es',
]);

interface Token {
  raw: string;
  lower: string;
}

function instrumentTokens(work: Work): Token[] {
  const tokens: Token[] = [];
  for (const piece of work.r.split(/\s+/)) {
    const raw = piece.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, '');
    if (raw === '') continue;
    const lower = raw.toLowerCase();
    if (FILLERS.has(lower)) continue;
    if (/^\d+(?:[.,]\d+)*$/.test(lower)) continue;
    tokens.push({ raw, lower });
  }
  return tokens;
}

function subPhrases(tokens: Token[]): Token[][] {
  const capped = tokens.slice(0, 8);
  const out: Token[][] = [];
  for (let length = capped.length; length >= 1; length -= 1) {
    for (let start = 0; start + length <= capped.length; start += 1) {
      out.push(capped.slice(start, start + length));
    }
  }
  return out;
}

/** Words too common in company names to identify a portfolio instrument on their own. */
const GENERIC_NAME_WORDS = new Set([
  'banco', 'grupo', 'financiero', 'compania', 'holding', 'argentina', 'sa', 'capital', 'fondo',
  'energia', 'inversiones', 'de', 'del',
]);

function nameWords(text: string): string[] {
  return stripAccents(text).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
}

/** True when `phrase` appears as whole, consecutive words of `name`. */
function containsWords(name: string[], phrase: string[]): boolean {
  for (let start = 0; start + phrase.length <= name.length; start += 1) {
    if (phrase.every((word, offset) => name[start + offset] === word)) return true;
  }
  return false;
}

/** Without a US-listing word, the local listing wins over a US one of the same company. */
function preferLocal(results: DirectoryEntry[], wantsUs: boolean): DirectoryEntry[] {
  if (wantsUs) return results;
  const local = results.filter((entry) => entry.panel.startsWith('arg_'));
  const localNames = new Set(local.map((entry) => searchKey(entry.name)));
  const localFamilies = new Set(local.map((entry) => entry.family));
  return results.filter(
    (entry) =>
      !entry.panel.startsWith('usa_') ||
      !(localFamilies.has(entry.family) || (entry.name !== '' && localNames.has(searchKey(entry.name)))),
  );
}

/** A fuzzy hit counts only when the query is a word prefix of the name or the symbol. */
function isPrefixHit(entry: DirectoryEntry, query: string): boolean {
  const key = searchKey(query);
  if (key === '') return false;
  if (searchKey(entry.symbol).startsWith(key)) return true;
  if (searchKey(entry.name).startsWith(key)) return true;
  const words = nameWords(entry.name);
  const queryWords = nameWords(query);
  return queryWords.length > 0 && queryWords.every((q) => words.some((w) => w.startsWith(q)));
}

interface Wanted {
  series: Settlement | null;
  generic: boolean;
  priceUsd: boolean;
}

function wantedSettlement(wanted: Wanted, family: DirectoryEntry[]): Settlement | null {
  if (wanted.series !== null) return wanted.series;
  if (wanted.generic || wanted.priceUsd) {
    if (family.some((entry) => entry.settlement === 'MEP')) return 'MEP';
    if (family.some((entry) => entry.settlement === 'USD')) return 'USD';
  }
  return null;
}

function sameEntry(a: DirectoryEntry, b: DirectoryEntry): boolean {
  return a.symbol === b.symbol && a.panel === b.panel && a.settlement === b.settlement;
}

function pickFromResults(
  allResults: DirectoryEntry[],
  query: string,
  wanted: Wanted,
): { entry: DirectoryEntry; alternatives: DirectoryEntry[] } {
  const results = preferLocal(allResults, wanted.series === 'USD');
  const family = results.filter((entry) => entry.family === results[0]!.family);
  const key = searchKey(query);
  const exactVariant = family.find((entry) => entry.symbol !== entry.family && searchKey(entry.symbol) === key);
  let entry = exactVariant;
  if (entry === undefined) {
    const settlement = wantedSettlement(wanted, family);
    entry = (settlement !== null ? family.find((e) => e.settlement === settlement) : undefined) ?? family[0]!;
  }
  const chosen = entry;
  return { entry: chosen, alternatives: results.filter((other) => !sameEntry(other, chosen)).slice(0, 5) };
}


/** Alternative spoken names of a portfolio instrument: first distinctive name word, base ticker. */
export function instrumentNicknames(item: PhraseInstrument): string[] {
  const out: string[] = [];
  const word = nameWords(item.name).find(
    (w) => w.length >= 3 && !GENERIC_NAME_WORDS.has(w) && !FILLERS.has(w) && !/^\d+$/.test(w),
  );
  if (word !== undefined) out.push(word);
  const base = baseTicker(item.ticker).toLowerCase();
  if (base !== item.ticker.toLowerCase()) out.push(base);
  return out;
}

/** Ticker without its series suffix (AMZND -> AMZN), using the directory family when known. */
function baseTicker(ticker: string): string {
  return findInstrument(ticker)?.family ?? ticker;
}

function holdingTotal(item: PhraseInstrument): Decimal {
  let total = new Decimal(0);
  for (const holding of item.holdings ?? []) {
    const parsed = decimalString(holding.quantity);
    if (parsed !== null) total = total.plus(parsed);
  }
  return total;
}

function openHoldings(item: PhraseInstrument): { platformId: string; quantity: string }[] {
  const out: { platformId: string; quantity: string }[] = [];
  for (const holding of item.holdings ?? []) {
    const parsed = decimalString(holding.quantity);
    if (parsed !== null && new Decimal(parsed).gt(0)) out.push({ platformId: holding.platformId, quantity: parsed });
  }
  return out;
}

function portfolioItemMatches(item: PhraseInstrument, words: string[], key: string): boolean {
  if (searchKey(item.name) === key || containsWords(nameWords(item.name), words)) return true;
  return words.length === 1 && instrumentNicknames(item).includes(words[0]!);
}

function resolveInstrument(
  tokens: Token[],
  context: PhraseContext,
  wanted: Wanted,
): { instrument: ParsedInstrument; alternatives: DirectoryEntry[]; entry: DirectoryEntry | null } | null {
  // 1. Instruments already in the portfolio: by ticker, then by name or nickname.
  let existing: PhraseInstrument | undefined;
  let matches: PhraseInstrument[] = [];
  for (const token of tokens) {
    existing = context.instruments.find((item) => item.ticker.toLowerCase() === token.lower);
    if (existing !== undefined) break;
  }
  if (existing === undefined) {
    outer: for (const phrase of subPhrases(tokens)) {
      const key = searchKey(phrase.map((t) => t.lower).join(' '));
      if (key.length < 3) continue;
      const words = phrase.map((t) => t.lower);
      if (words.every((word) => GENERIC_NAME_WORDS.has(word))) continue;
      const hits = context.instruments.filter((item) => portfolioItemMatches(item, words, key));
      if (hits.length > 0) {
        matches = hits;
        existing = hits[0];
        break outer;
      }
    }
  }
  // Several series of one company in the portfolio and none asked for: the one held more wins.
  let siblingAlternatives: DirectoryEntry[] = [];
  if (existing !== undefined && matches.length > 1 && wanted.series === null && !wanted.generic && !wanted.priceUsd) {
    const family = baseTicker(existing.ticker);
    const siblings = matches.filter((item) => baseTicker(item.ticker) === family);
    if (siblings.length > 1) {
      let best = siblings[0]!;
      for (const item of siblings.slice(1)) if (holdingTotal(item).gt(holdingTotal(best))) best = item;
      existing = best;
      siblingAlternatives = siblings
        .filter((item) => item !== best)
        .map((item) => findInstrument(item.ticker))
        .filter((entry): entry is DirectoryEntry => entry !== undefined);
    }
  }
  if (existing !== undefined) {
    const known = findInstrument(existing.ticker);
    if (known !== undefined) {
      const results = searchInstruments(known.family, 60).filter((entry) => entry.family === known.family);
      const settlement = wantedSettlement(wanted, results);
      if (settlement !== null && settlement !== known.settlement) {
        const target = results.find((entry) => entry.settlement === settlement);
        if (target !== undefined) {
          const inPortfolio = context.instruments.find(
            (item) => item.ticker.toUpperCase() === target.symbol.toUpperCase(),
          );
          if (inPortfolio !== undefined) {
            return {
              instrument: { kind: 'existing', id: inPortfolio.id, ticker: inPortfolio.ticker },
              alternatives: [],
              entry: target,
            };
          }
          return {
            instrument: { kind: 'directory', entry: target },
            alternatives: results.filter((entry) => !sameEntry(entry, target)).slice(0, 5),
            entry: target,
          };
        }
      }
    }
    return {
      instrument: { kind: 'existing', id: existing.id, ticker: existing.ticker },
      alternatives: siblingAlternatives,
      entry: known ?? null,
    };
  }

  // 2. Upper-case ticker-like tokens win directly.
  for (const token of tokens) {
    if (/^[A-Z][A-Z0-9]*(?:\.[A-Z0-9]+)?$/.test(token.raw) && token.raw.length >= 2 && token.raw.length <= 8) {
      if (findInstrument(token.raw) !== undefined) {
        const results = searchInstruments(token.raw, 60);
        if (results.length > 0) {
          const { entry, alternatives } = pickFromResults(results, token.raw, wanted);
          return { instrument: { kind: 'directory', entry }, alternatives, entry };
        }
      }
    }
  }

  // 3. Directory search, longest sensible query first.
  for (const phrase of subPhrases(tokens)) {
    const query = phrase.map((t) => t.raw).join(' ');
    const key = searchKey(query);
    if (phrase.length === 1 && key.length < 3 && findInstrument(query) === undefined) continue;
    if (key.length < 2) continue;
    const results = preferLocal(
      searchInstruments(query, 60).filter((entry) => isPrefixHit(entry, query)),
      wanted.series === 'USD',
    );
    if (results.length === 0) continue;
    const { entry, alternatives } = pickFromResults(results, query, wanted);
    return { instrument: { kind: 'directory', entry }, alternatives, entry };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

const BUY_RE = /\b(?:compr(?:e|o|a|ar|amos|aron|ado)|adquir\w*|sum(?:e|o|ar|amos))\b/g;
const SELL_RE = /\b(?:vend(?:i|e|o|er|imos|ieron|io|ido)|venta)\b/g;

const CURRENCY_PREFIX = String.raw`(?:us\s?\$|u\$s|u\$d|usd|ars|\$)`;
const CURRENCY_SUFFIX = String.raw`(?:pesos|peso|dolares|dolar|usd|us\$|u\$s|ars)(?![a-z])`;

function currencyOf(marker: string | undefined): 'ARS' | 'USD' | null {
  if (marker === undefined || marker === '') return null;
  const text = marker.replace(/\s/g, '');
  if (text === '$' || text.startsWith('peso') || text === 'ars') return 'ARS';
  return 'USD';
}

export function parseOperationPhrase(text: string, context: PhraseContext): ParsedOperation {
  const result: ParsedOperation = {
    side: null,
    quantity: null,
    price: null,
    priceCurrency: null,
    series: null,
    date: null,
    platform: null,
    platformSource: null,
    instrument: null,
    alternatives: [],
    fees: null,
    total: null,
    priceConflict: null,
    fciHint: false,
    quantityAll: false,
    missing: [],
  };
  try {
    parse(String(text ?? ''), context, result);
  } catch {
    // Never throw: whatever was read so far stays, the rest is reported as missing.
  }
  const missing: MissingField[] = [];
  if (result.side === null) missing.push('side');
  if (result.quantity === null) missing.push('quantity');
  if (result.instrument === null) missing.push('instrument');
  if (result.platform === null) missing.push('platform');
  if (result.price === null) missing.push('price');
  if (result.date === null) missing.push('date');
  result.missing = missing;
  return result;
}


/** Context-based defaults, only for what the phrase did not say. */
function inferPlatformAndQuantity(result: ParsedOperation, context: PhraseContext): void {
  const known = new Set(context.platforms.map((platform) => platform.id));
  const item =
    result.instrument?.kind === 'existing'
      ? context.instruments.find((candidate) => candidate.id === (result.instrument as { id: string }).id)
      : undefined;
  if (result.platform === null) {
    const held = item !== undefined ? openHoldings(item).filter((h) => known.has(h.platformId)) : [];
    if (result.side === 'sell' && held.length === 1) {
      result.platform = { kind: 'existing', id: held[0]!.platformId };
      result.platformSource = 'holding';
    } else if (context.platforms.length === 1) {
      result.platform = { kind: 'existing', id: context.platforms[0]!.id };
      result.platformSource = 'only';
    } else if (
      result.side === 'buy' &&
      typeof context.recentPlatformId === 'string' &&
      known.has(context.recentPlatformId)
    ) {
      result.platform = { kind: 'existing', id: context.recentPlatformId };
      result.platformSource = 'recent';
    }
  }
  if (result.quantityAll && result.quantity === null && item !== undefined && result.platform?.kind === 'existing') {
    const platformId = result.platform.id;
    const holding = openHoldings(item).find((h) => h.platformId === platformId);
    if (holding !== undefined) result.quantity = holding.quantity;
  }
}

function parse(text: string, context: PhraseContext, result: ParsedOperation): void {
  const stripped = stripAccents(text);
  const work: Work = { r: stripped, n: stripped.toLowerCase() };
  if (work.r.length !== work.n.length) work.r = work.n;

  const today = parseIso(context.today) !== null ? context.today : new Date().toISOString().slice(0, 10);

  // One operation per sentence: drop everything from the second side verb on.
  const sideHits: { index: number; end: number; side: 'buy' | 'sell' }[] = [];
  for (const match of work.n.matchAll(BUY_RE)) {
    sideHits.push({ index: match.index, end: match.index + match[0].length, side: 'buy' });
  }
  for (const match of work.n.matchAll(SELL_RE)) {
    sideHits.push({ index: match.index, end: match.index + match[0].length, side: 'sell' });
  }
  sideHits.sort((a, b) => a.index - b.index);
  if (sideHits.length > 0) {
    result.side = sideHits[0]!.side;
    if (sideHits.length > 1) {
      const cut = sideHits[1]!.index;
      work.r = work.r.slice(0, cut);
      work.n = work.n.slice(0, cut);
    }
    blank(work, sideHits[0]!.index, sideHits[0]!.end);
  }

  normalizeSpokenTickers(work, context);

  // Fees.
  const feeA = take(
    work,
    new RegExp(String.raw`\bcon\s+${CURRENCY_PREFIX}?\s*(${NUM})\s*(?:${CURRENCY_SUFFIX})?\s*de\s+comisi(?:o|ó)n(?:es)?\b`),
  );
  const feeB =
    feeA ??
    take(
      work,
      new RegExp(String.raw`\bcomisi(?:o|ó)n(?:es)?\s*(?:de\s+)?${CURRENCY_PREFIX}?\s*(${NUM})(?:\s*${CURRENCY_SUFFIX})?`),
    );
  if (feeB) result.fees = positive(parseNumber(feeB[1]!));

  // Mutual funds: not resolvable from a phrase in v1.
  const fciHint = /\b(?:cuota\s?partes?|fondos?|fci|money\s+market)\b/.test(work.n);
  result.fciHint = fciHint;

  // Date.
  const date = extractDate(work, today);
  if (date.found) result.date = date.iso;
  else result.date = today;
  const dateUnparseable = date.found && date.iso === null;

  // Platform, first pass (names that are not also a stock).
  const candidates = platformCandidates(context);
  result.platform = extractPlatform(work, candidates, false, () => true);

  // Total amount of the operation: "$100.000 de AL30", "100.000 pesos de AL30".
  let explicitCurrency: 'ARS' | 'USD' | null = null;
  const notPrice = String.raw`(?<!\b(?:a|precio|precio\s+de|cotizacion)\s+)`;
  const ofInstrument = String.raw`(?=\s+de\s+(?!comision))`;
  const totalRegexes = [
    new RegExp(String.raw`${notPrice}(?<![a-z0-9])(${CURRENCY_PREFIX})\s*(${NUM})(?:\s*(${CURRENCY_SUFFIX}))?${ofInstrument}`),
    new RegExp(String.raw`${notPrice}\b()(${NUM})\s*(${CURRENCY_SUFFIX})${ofInstrument}`),
  ];
  for (const re of totalRegexes) {
    const match = take(work, re);
    if (match === null) continue;
    const total = positive(parseNumber(match[2]!));
    if (total === null) continue;
    result.total = total;
    explicitCurrency = currencyOf(match[1]) ?? currencyOf(match[3]);
    break;
  }

  // Price.
  let priceCurrencyStated: 'ARS' | 'USD' | null = null;
  const priceRegexes = [
    new RegExp(String.raw`\b(?:a|precio(?:\s+de)?|cotizacion)\s+(${CURRENCY_PREFIX})?\s*(${NUM})(?:\s*(${CURRENCY_SUFFIX}))?`),
    new RegExp(String.raw`\bpor\s+(${CURRENCY_PREFIX})\s*(${NUM})(?:\s*(${CURRENCY_SUFFIX}))?`),
    new RegExp(String.raw`\bpor\s+()(${NUM})\s*(${CURRENCY_SUFFIX})`),
    new RegExp(String.raw`(?<![a-z0-9])(${CURRENCY_PREFIX})\s*(${NUM})(?:\s*(${CURRENCY_SUFFIX}))?`),
  ];
  for (const re of priceRegexes) {
    const match = take(work, re);
    if (match === null) continue;
    const price = positive(parseNumber(match[2]!));
    if (price === null) continue;
    result.price = price;
    priceCurrencyStated = currencyOf(match[1]) ?? currencyOf(match[3]);
    explicitCurrency = priceCurrencyStated ?? explicitCurrency;
    break;
  }
  // "por 100.000" with no currency marker is the operation total.
  if (result.total === null) {
    const match = take(work, new RegExp(String.raw`\bpor\s+(${NUM})\b`));
    if (match !== null) result.total = positive(parseNumber(match[1]!));
  }

  // "Sell everything": the whole position instead of a quantity.
  if (result.side === 'sell') {
    const allRegexes = [
      /\btoda\s+(?:la|mi)\s+(?:posicion|tenencia)(?:\s+de)?\b/,
      /\b(?:el\s+)?total\s+de\b(?!\s*[\d$])/,
      /\b(?:todo|toda|todos|todas)\b(?:\s+(?:mis|mi|los|las|el|la|lo))?/,
    ];
    for (const re of allRegexes) {
      if (take(work, re) !== null) {
        result.quantityAll = true;
        break;
      }
    }
  }

  // Series words.
  let series: Settlement | null = null;
  let generic = false;
  if (take(work, /\b(?:en\s+)?(?:estados\s+unidos|nueva\s+york|new\s+york|wall\s+street|ny|eeuu|ee\.?\s?uu\.?|usa)\b/)) {
    series = 'USD';
  }
  if (take(work, /\b(?:(?:en\s+)?dolar(?:es)?\s+)?(?:cable|ccl)\b|\bcontado\s+con\s+liqui\w*/)) series = 'CCL';
  if (take(work, /\b(?:en\s+)?dolar(?:es)?\s+bolsa\b|\b(?:(?:en\s+)?dolar(?:es)?\s+)?mep\b/)) series = 'MEP';
  if (take(work, /\ben\s+(?:dolar(?:es)?|usd|us\$|u\$s)(?![a-z])/)) generic = true;
  if (take(work, /\ben\s+pesos\b/)) series = series ?? 'ARS';
  if (series === 'MEP' || series === 'CCL') generic = false;

  // Quantity.
  const candidates2 = findQuantityCandidates(work.n).filter((c) => !c.weak || c.unitAfter);
  const chosen = candidates2.find((c) => c.unitAfter) ?? candidates2[0];
  if (chosen !== undefined) {
    result.quantity = positive(chosen.value.toFixed());
    if (result.quantity !== null) blank(work, chosen.start, chosen.end);
  }
  if (result.quantity !== null) result.quantityAll = false;

  // Platform, second pass (names that are also stocks): only when an instrument remains.
  if (result.platform === null) {
    result.platform = extractPlatform(work, candidates, true, () => {
      const left = instrumentTokens(work);
      return left.length > 0;
    });
  }

  if (result.platform !== null) result.platformSource = 'said';

  // Instrument.
  const wanted: Wanted = {
    series,
    generic,
    priceUsd: (explicitCurrency ?? null) === 'USD',
  };
  const resolved = fciHint ? null : resolveInstrument(instrumentTokens(work), context, wanted);
  let entry: DirectoryEntry | null = null;
  if (resolved !== null) {
    result.instrument = resolved.instrument;
    result.alternatives = resolved.alternatives;
    entry = resolved.entry;
  }

  inferPlatformAndQuantity(result, context);

  // Series reported: what was asked, resolved to what the instrument really has.
  if (series !== null || generic) {
    result.series = entry !== null && result.instrument?.kind === 'directory' ? entry.settlement : (series ?? 'MEP');
    if (series !== null && entry === null) result.series = series;
  }

  // Price currency: explicit marker, else implied by the series, else the listing's own.
  if (explicitCurrency !== null && (result.price !== null || result.total !== null)) {
    result.priceCurrency = explicitCurrency;
  } else if (result.price !== null) {
    if (series === 'ARS') result.priceCurrency = 'ARS';
    else if (series !== null || generic) result.priceCurrency = 'USD';
    else if (entry !== null) result.priceCurrency = entry.currency === 'USD' ? 'USD' : 'ARS';
  }

  // A stated currency that disagrees with the chosen instrument: ask instead of guessing.
  if (result.price !== null && priceCurrencyStated !== null && result.instrument !== null) {
    let instrumentCurrency: 'ARS' | 'USD' | null = null;
    if (result.instrument.kind === 'existing') {
      const id = result.instrument.id;
      instrumentCurrency = context.instruments.find((item) => item.id === id)?.currency ?? null;
    }
    if (instrumentCurrency === null && entry !== null) instrumentCurrency = entry.currency === 'USD' ? 'USD' : 'ARS';
    if (instrumentCurrency !== null && instrumentCurrency !== priceCurrencyStated) {
      result.priceConflict = { stated: priceCurrencyStated, instrument: instrumentCurrency };
      result.price = null;
    }
  }

  if (dateUnparseable) result.date = null;
}

// ---------------------------------------------------------------------------
// Payouts ("cobré 25 de AL30")
// ---------------------------------------------------------------------------

export type PayoutPhraseMissing = 'instrument' | 'platform' | 'amount' | 'date';

export interface PayoutHolding {
  instrumentId: string;
  platformId: string;
}

export interface ParsedPayout {
  /** Null when the sentence does not say it: the form's default applies. */
  kind: 'dividend' | 'interest' | 'amortization' | null;
  /** Two kinds in one sentence: they are recorded separately. */
  mixedKinds: boolean;
  amount: string | null;
  currency: 'ARS' | 'USD' | null;
  /** Today when unsaid; null when said but not understood. */
  date: string | null;
  /** Set only when exactly one holding fits. */
  holding: PayoutHolding | null;
  /** Holdings of the instrument that was named. Empty when none was. */
  candidates: PayoutHolding[];
  /** A ticker that was named and is not held. */
  unheldTicker: string | null;
  /** A platform that was named and does not hold the instrument. */
  unheldPlatform: string | null;
  missing: PayoutPhraseMissing[];
}

/** Verbs of putting money in: such a sentence is a purchase, not a payout. */
const ACQUIRE_RE =
  /\b(?:compr\w*|adquir\w*|suscrib\w*|suscripto|(?:re)?(?:inverti|invierto|invertimos)|agregu\w*|agrego|agregamos|sum(?:e|o|ar|amos))\b/;

const RECEIVED_RE = /\b(?:cobr(?:e|o|ar|amos|aron)|me\s+pagaron)\b/;

/** True for sentences about money received. */
export function isPayoutPhrase(phrase: string): boolean {
  // "Renta fija" and "renta variable" name funds, not a coupon.
  const plain = stripAccents(phrase).toLowerCase().replace(/\brenta\s+(?:fija|variable)\b/g, ' ');
  // Money said to be received wins over what was then done with it.
  if (RECEIVED_RE.test(plain)) return true;
  if (ACQUIRE_RE.test(plain)) return false;
  return /\b(?:cobr(?:e|o|ar|amos|aron)|me\s+(?:pago|pagaron|depositaron|acreditaron|acredito)|dividendos?|rentas?|cupon(?:es)?|interes(?:es)?|amortiz(?:o|aron|acion|aciones))\b/.test(
    plain,
  );
}

const PAYOUT_KIND_WORDS: [NonNullable<ParsedPayout['kind']>, RegExp][] = [
  ['dividend', /\bdividendos?\b/],
  ['interest', /\b(?:rentas?|cupon(?:es)?|interes(?:es)?)\b/],
  ['amortization', /\bamortiz(?:o|aron|acion|aciones)\b/],
];

const PAYOUT_VERBS = /\b(?:cobr(?:e|o|ar|amos|aron)|pago|pagaron|depositaron|acreditaron|acredito)\b/g;

/** Instruments of the portfolio named by ticker, else by name or nickname. */
function heldMatches(tokens: Token[], context: PhraseContext): PhraseInstrument[] {
  for (const token of tokens) {
    const item = context.instruments.find((candidate) => candidate.ticker.toLowerCase() === token.lower);
    if (item !== undefined) return [item];
  }
  for (const phrase of subPhrases(tokens)) {
    const words = phrase.map((token) => token.lower);
    const key = searchKey(words.join(' '));
    if (key.length < 3 || words.every((word) => GENERIC_NAME_WORDS.has(word))) continue;
    const hits = context.instruments.filter((item) => portfolioItemMatches(item, words, key));
    if (hits.length > 0) return hits;
  }
  return [];
}

/**
 * Parses a payout sentence against the holdings in `context` (an instrument's
 * `holdings` are the platforms where it was bought). Never picks among several
 * holdings.
 */
export function parsePayoutPhrase(text: string, context: PhraseContext): ParsedPayout {
  const stripped = stripAccents(String(text ?? ''));
  const work: Work = { r: stripped, n: stripped.toLowerCase() };
  if (work.r.length !== work.n.length) work.r = work.n;
  const today = parseIso(context.today) !== null ? context.today : new Date().toISOString().slice(0, 10);

  const kinds = PAYOUT_KIND_WORDS.map(([kind, re]) => ({ kind, at: work.n.search(re) }))
    .filter((hit) => hit.at >= 0)
    .sort((a, b) => a.at - b.at);
  for (const [, re] of PAYOUT_KIND_WORDS) {
    while (take(work, re) !== null);
  }
  for (const match of work.n.matchAll(PAYOUT_VERBS)) blank(work, match.index, match.index + match[0].length);

  // Dates go first: their "de" belongs to them.
  const found = extractDate(work, today);
  const date = found.found ? found.iso : today;

  // "renta de al 30": this "de" is also a ticker (Deere) and would block the rewrite of
  // "al 30". Kept after a single letter or "ge", where it spells the letter d.
  for (const match of work.n.matchAll(/(?<!\b(?:[a-z]|ge)\s+)\bde\b/g)) {
    blank(work, match.index, match.index + match[0].length);
  }
  normalizeSpokenTickers(work, context);

  const platforms = platformCandidates(context);
  let platform = extractPlatform(work, platforms, false, () => true);

  // Amount: next to a currency first, else the first number.
  let amount: string | null = null;
  let currency: 'ARS' | 'USD' | null = null;
  const money =
    take(work, new RegExp(String.raw`(?<![a-z0-9])(${CURRENCY_PREFIX})\s*(${NUM})(?:\s*(${CURRENCY_SUFFIX}))?`)) ??
    take(work, new RegExp(String.raw`\b()(${NUM})\s*(${CURRENCY_SUFFIX})`));
  if (money !== null) {
    amount = positive(parseNumber(money[2]!));
    currency = currencyOf(money[1]) ?? currencyOf(money[3]);
  } else {
    const number = findQuantityCandidates(work.n).find((candidate) => !candidate.weak);
    if (number !== undefined) {
      amount = positive(number.value.toFixed());
      blank(work, number.start, number.end);
    }
  }
  const spoken = take(work, new RegExp(String.raw`\b(${CURRENCY_SUFFIX})`));
  currency ??= currencyOf(spoken?.[1]);

  platform ??= extractPlatform(work, platforms, true, () => instrumentTokens(work).length > 0);

  const tokens = instrumentTokens(work);
  const matches = heldMatches(tokens, context);
  const candidates = matches.flatMap((item) =>
    (item.holdings ?? []).map((held) => ({ instrumentId: item.id, platformId: held.platformId })),
  );
  const named = platform?.kind === 'existing' ? platform.id : null;
  const fitting =
    platform === null ? candidates : candidates.filter((candidate) => candidate.platformId === named);
  const holding = fitting.length === 1 ? fitting[0]! : null;

  const unheld =
    candidates.length > 0
      ? undefined
      : tokens.find((token) => token.raw.length >= 2 && findInstrument(token.raw) !== undefined);
  const unheldPlatform =
    platform !== null && candidates.length > 0 && fitting.length === 0
      ? platform.kind === 'new'
        ? platform.name
        : (context.platforms.find((item) => item.id === named)?.name ?? null)
      : null;

  const missing: PayoutPhraseMissing[] = [];
  if (candidates.length === 0) missing.push('instrument');
  else if (holding === null) missing.push('platform');
  if (amount === null) missing.push('amount');
  if (date === null) missing.push('date');

  return {
    kind: kinds[0]?.kind ?? null,
    mixedKinds: kinds.length > 1,
    amount,
    currency,
    date,
    holding,
    candidates,
    unheldTicker: unheld === undefined ? null : unheld.raw.toUpperCase(),
    unheldPlatform,
    missing,
  };
}
