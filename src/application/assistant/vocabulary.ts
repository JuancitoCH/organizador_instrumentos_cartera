import { instrumentNicknames, platformAliasesFor, type PhraseContext } from './parse';

/**
 * Phrases to bias on-device speech recognition (SpeechRecognition `phrases` with a boost).
 * Portfolio items come first, then platforms, then the domain keywords. MDN warns that high
 * boosts cause false matches, so every value stays at or below 3.5.
 */
export interface SpeechPhrase {
  phrase: string;
  boost: number;
}

const MAX_PHRASES = 150;

const DOMAIN_KEYWORDS = [
  'compré', 'vendí', 'cedear', 'cedears', 'nominales', 'cuotapartes', 'MEP', 'dólar MEP', 'cable',
  'CCL', 'dólar bolsa', 'comisión', 'pesos', 'dólares', 'anteayer',
];

/** How a recognizer is likely to write a ticker: "AL30" and "al 30". */
function spokenForms(ticker: string): string[] {
  const upper = ticker.trim().toUpperCase();
  const split = /^([A-Z]+)(\d{1,2})$/.exec(upper);
  return split === null ? [upper] : [upper, `${split[1]!.toLowerCase()} ${split[2]!}`];
}

export function speechPhrases(context: PhraseContext): SpeechPhrase[] {
  const seen = new Set<string>();
  const portfolio: SpeechPhrase[] = [];
  const add = (list: SpeechPhrase[], phrase: string, boost: number) => {
    const text = phrase.trim();
    const key = text.toLowerCase();
    if (text === '' || seen.has(key)) return;
    seen.add(key);
    list.push({ phrase: text, boost });
  };

  const instruments = context.instruments ?? [];
  for (const item of instruments) for (const form of spokenForms(item.ticker)) add(portfolio, form, 3);
  for (const item of instruments) {
    add(portfolio, item.name, 2.5);
    for (const nickname of instrumentNicknames(item)) add(portfolio, nickname, 2.5);
  }
  for (const platform of context.platforms ?? []) {
    add(portfolio, platform.name, 2.5);
    for (const alias of platformAliasesFor(platform.name)) add(portfolio, alias, 2.5);
  }

  const keywords: SpeechPhrase[] = [];
  for (const keyword of DOMAIN_KEYWORDS) add(keywords, keyword, 1.5);

  return [...portfolio.slice(0, Math.max(0, MAX_PHRASES - keywords.length)), ...keywords];
}
