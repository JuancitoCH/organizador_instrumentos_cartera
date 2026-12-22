# 12 — Voice / natural-language operation entry (proposal)

Status: **v1 decided and in progress** (2026-12-17, D23). Branch: `feat/voice-assistant`. Layers v1.1 (Gemini Nano) and v2 (server) remain proposals.

## Goal

Let the owner say or type something like *"compré 10 Amazon en dólares MEP a 1,85 ayer en Balanz"* and get the operation drawer filled in: instrument, side, quantity, price, currency, date, platform. The user always reviews and confirms; nothing is saved without a click.

## What the AI actually has to do

Most of the work is already deterministic in the app:

| Step | Who does it today |
|---|---|
| Name → instrument and series (pesos / MEP / cable / US) | `searchInstruments` over the bundled directory (D21) |
| Current price | Data912 / ArgentinaDatos auto price on the form |
| FX on the trade date | MEP fetch + per-platform overrides (D15) |
| Totals, CPP, validation | engine + form preview |

So the model only needs to turn free speech into a small, typed draft:

```ts
type OperationDraft = {
  side: 'buy' | 'sell' | 'deposit' | 'withdrawal' | null;
  instrumentQuery: string | null; // "amazon", "AL30", "galicia"
  series: 'ars' | 'mep' | 'ccl' | 'usa' | null;
  quantity: string | null;        // decimal string
  price: string | null;           // decimal string; null → auto price
  currency: 'ARS' | 'USD' | null;
  date: string | null;            // ISO; "ayer", "el 3 de marzo" resolved
  platform: string | null;        // matched against configured platforms
};
```

The existing resolvers then fill everything else. This keeps the AI part small, testable and replaceable.

## Options

### A. Fully in the browser (keeps D1: one file, no backend)

1. **Speech → text**
   - Web Speech API `SpeechRecognition` with `processLocally = true` where supported (Chrome on-device since ~139). Default (`false`) may send audio to the browser vendor's cloud, so request on-device and fall back to a text box otherwise. 0 MB in the bundle.
   - Whisper via Transformers.js (WebGPU/WASM): fully local and private, but tiny ≈ 40–75 MB, small ≈ 250+ MB downloaded from a CDN on first use; slow on phones. Breaks "no external code/data on load" unless lazy-loaded behind an explicit opt-in.
2. **Text → draft**
   - **Deterministic Spanish parser** (verbs compré/vendí/deposité, numbers with es-AR separators, "a 1,85", "en dólares/MEP/cable", relative dates, platform names) + directory search. Works everywhere, offline, instant, fully testable. Weak on unusual phrasing.
   - **Chrome Prompt API (Gemini Nano)** with `responseConstraint` (JSON Schema). Stable on the web since Chrome 148, Spanish supported. Desktop only, needs a capable machine and a one-time model download by Chrome; not on mobile, Firefox or Safari. Good as progressive enhancement.
   - WebLLM / Transformers.js small LLMs (Qwen/Gemma 0.5–1B): 300 MB–1 GB downloads, heavy for phones. Not worth it for this narrow task.

### B. Local server on the user's machine (Ollama / llama.cpp)

Strong models, private, but requires installing and running software, CORS from GitHub Pages to `localhost`, and does not work on phones. Contradicts the "no install" product rule (D1). Not recommended for the end client.

### C. Remote server (our API + hosted LLM)

A small backend (could be Go) that receives **only the transcribed sentence** plus the directory candidates and calls a hosted model (e.g. Claude Haiku 5.5, ~$0.10/M input tokens; a request is a few hundred tokens). Best accuracy on any device.

Costs: hosting, an API key that must stay on the server, authentication/rate limits so the endpoint is not abused, a privacy notice (the sentence leaves the device), and the app stops being fully offline for this feature. Portfolio data and the `.cartera` file still never leave the browser.

## Recommendation

Layered, each layer shippable on its own:

1. **v1 — "Cargar por voz o texto" with no model:** a text field + mic button (Web Speech, on-device when available), deterministic parser → `OperationDraft` → existing resolvers → pre-filled operation drawer with highlighted fields to confirm. Covers the common phrasing, works on GitHub Pages, on phones, offline. Pure TS, unit-tested like the engine.
2. **v1.1 — Gemini Nano enhancement:** when `LanguageModel.availability()` is `available`, use it with the same JSON Schema for sentences the parser could not fully resolve. Same output type, same confirmation UI.
3. **v2 — only if v1 falls short with the real client:** optional server mode (option C) behind a setting, opt-in, with the privacy trade-off stated in the UI.

Measure before escalating: keep a test corpus of real phrases (anonymized) and track how many the parser resolves.

## Should the project move to Go?

Not now. Reasons:

- There is no server today; the app is a static file on GitHub Pages. Go would add a runtime to host and operate without adding a feature.
- The engine (CPP, TWR, decimal money, schema migrations, encryption) is TypeScript with ~409 tests and must run in the browser to keep data local. Moving it to a Go server would send portfolio data off the device, against the product's privacy model; compiling Go to WASM would duplicate logic and grow the bundle by megabytes.
- If option C is chosen, Go is a good fit **for that server only**: a thin, stateless API (LLM proxy, auth, rate limit, optional cached quotes). The HTML/TS front end and the engine stay as they are. That split avoids a rewrite.

Revisit Go if the product grows server responsibilities: multi-device sync, accounts, scheduled price snapshots, or shared portfolios.

## Open questions for the owner

- Does the end client use mostly phone or desktop, and which browser? (Decides how much Gemini Nano helps.)
- Is sending the spoken sentence (not the portfolio) to a server acceptable for them?
- Typical phrasing: one operation per sentence, or several ("compré 10 AL30 y vendí 5 GGAL")?

## v1 as built

- `src/application/assistant/parse.ts`: `parseOperationPhrase(text, context)`, pure and DOM-free. Recognizes side, quantity (digits in es-AR format and number words), price and its currency, fees, quote series (pesos, MEP, cable, US), dates (hoy, ayer, weekdays, "3 de marzo", dd/mm[/yy]), platform (configured names plus a broker alias table) and the instrument (portfolio first, then the bundled directory). Returns `missing` fields and up to 5 alternatives. Tests: `tests/assistant-parse.test.ts`.
- Operation drawer (new operations only): "Cargar con una frase" box with a text field and, when the browser has `SpeechRecognition`, a mic button. Dictation requests on-device recognition (`processLocally = true`) and does not fall back to cloud recognition in v1. The phrase pre-fills the form through the same events a user would trigger, so auto price, MEP FX and the preview run unchanged; filled fields are marked; nothing is saved until the user presses save.

Safety rules from review: when the stated price currency differs from the instrument's, the price is left blank and flagged; local BYMA listings win over US ADRs unless the phrase asks for the US; FCI phrases are not resolved by phrase in v1; a "por $N" / "$N de X" amount is treated as a total, not a unit price; an unparseable date is reported missing instead of defaulting to today; a second phrase clears the fields the first one filled.

Known limits: one operation per sentence; a number inside a bond name ("bonar 2030") can be read as the quantity; unknown brokers are ignored; `dd-mm-yyyy` with hyphens is not parsed; FCI by phrase is not supported yet.

## Portfolio vocabulary (D24)

The parser receives the open portfolio as context (`PhraseContext`): instruments with their currency and open quantity per platform, platform names, and the platform of the latest operation.

- **Inferred platform** when the phrase does not say one: for a sell, the only platform that holds the instrument ("tenencia"); otherwise the only platform in the portfolio ("única plataforma"); for a buy, the last used ("última usada"). The status line shows the reason.
- **"Vendí todo AL30"** fills the open quantity at that platform.
- **Series by holdings:** "amazon" with both AMZN and AMZND held picks the one with more quantity; the other is offered as an alternative.
- **Nicknames:** distinctive words of portfolio names and the ticker without its series suffix.
- **Spoken tickers:** "al 30", "al treinta", "ge de treinta y cinco", "g g a l" are joined into AL30, GD35, GGAL only when the result is a known ticker, the run starts with a single letter or one word, and no explicit ticker is already in the phrase ("ggal de ayer" stays GGAL).
- **Dictation biasing:** `speechPhrases(context)` lists portfolio tickers (written and spoken forms, boost 3), names and platforms (2.5) and domain words (1.5), capped at 150, and is passed to on-device recognition through the experimental `SpeechRecognition.phrases` API. If the engine answers `phrases-not-supported`, dictation restarts once without it.
