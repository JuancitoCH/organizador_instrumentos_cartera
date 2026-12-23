import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/** Layer boundaries of `src/`. Dependencies point inwards, towards the domain. */
const ALLOWED: Record<string, readonly string[]> = {
  domain: ['domain'],
  application: ['application', 'domain'],
  infrastructure: ['infrastructure', 'application', 'domain'],
  presentation: ['presentation', 'infrastructure', 'application', 'domain'],
  'main.ts': ['presentation', 'infrastructure', 'application', 'domain'],
};
const PURE_LAYERS = ['domain', 'application'];
const PURE_PACKAGES = ['decimal.js', 'zod'];
/** `document.` alone is not listed: it is a common name for a CarteraDocument. */
const BROWSER_GLOBALS = [
  /\bdocument\.(?:querySelector|getElement|createElement|body\b|documentElement|addEventListener)/,
  /\b(?:window|globalThis|location|crypto)\./,
  /\b(?:localStorage|sessionStorage|indexedDB|navigator|XMLHttpRequest|Blob)\b/,
  /\bfetch\b(?!\s*:)/,
];

const root = fileURLToPath(new URL('..', import.meta.url)).replace(/\\/g, '/');

function listSources(directory: string): string[] {
  return readdirSync(posix.join(root, directory)).flatMap((name) => {
    const path = posix.join(directory, name);
    if (statSync(posix.join(root, path)).isDirectory()) return listSources(path);
    return path.endsWith('.ts') ? [path] : [];
  });
}

/** Removes comments and keeps string literals, so prose never looks like code. */
function withoutComments(source: string): string {
  return source.replace(
    /('(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\.|[^`\\])*`)|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g,
    (_match, literal: string | undefined) => literal ?? '',
  );
}

/** Static, type-only, re-export, dynamic and side-effect specifiers. */
function importsOf(code: string): string[] {
  const pattern = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s*)(['"`])([^'"`\n]+)\1/g;
  return [...code.matchAll(pattern)].map((match) => match[2] ?? '');
}

function resolveImport(file: string, specifier: string): string {
  const base = posix.join(posix.dirname(file), specifier);
  const found = [base, `${base}.ts`, `${base}/index.ts`].find((candidate) => {
    const path = posix.join(root, candidate);
    return existsSync(path) && statSync(path).isFile();
  });
  return found ?? `unresolved:${base}`;
}

/** `src/domain/x.ts` is in `domain`; `src/main.ts` is its own entry. */
function layerOf(file: string): string {
  return file.split('/')[1] ?? '';
}

const sources = listSources('src').map((file) => {
  const code = withoutComments(readFileSync(posix.join(root, file), 'utf8'));
  return { file, layer: layerOf(file), code, imports: importsOf(code) };
});

describe('architecture boundaries', () => {
  it('keeps every source file in a layer', () => {
    const stray = sources
      .map((source) => source.file)
      .filter((file) => !(layerOf(file) in ALLOWED) && file !== 'src/vite-env.d.ts');
    expect(stray).toEqual([]);
  });

  it('only lets imports point inwards', () => {
    const violations = sources.flatMap(({ file, layer, imports }) =>
      imports
        .filter((specifier) => specifier.startsWith('.'))
        .filter((specifier) => {
          const target = resolveImport(file, specifier);
          return !(ALLOWED[layer] ?? []).includes(layerOf(target));
        })
        .map((specifier) => `${file} imports '${specifier}'`),
    );
    expect(violations).toEqual([]);
  });

  it('keeps domain and application free of other packages', () => {
    const violations = sources
      .filter((source) => PURE_LAYERS.includes(source.layer))
      .flatMap(({ file, imports }) =>
        imports
          .filter((specifier) => !specifier.startsWith('.') && !PURE_PACKAGES.includes(specifier))
          .map((specifier) => `${file} imports '${specifier}'`),
      );
    expect(violations).toEqual([]);
  });

  it('keeps domain and application free of browser globals', () => {
    const violations = sources
      .filter((source) => PURE_LAYERS.includes(source.layer))
      .flatMap(({ file, code }) =>
        BROWSER_GLOBALS.filter((pattern) => pattern.test(code)).map(
          (pattern) => `${file} uses ${pattern.source}`,
        ),
      );
    expect(violations).toEqual([]);
  });

  it('uses only imports this test can follow', () => {
    const globs = sources
      .filter(({ code }) => /\bimport\.meta\.glob\b/.test(code))
      .map(({ file }) => file);
    expect(globs).toEqual([]);
  });

  it('lets only main.ts import the DOM shell', () => {
    const importers = sources
      .filter(({ file, imports }) =>
        imports.some((specifier) => resolveImport(file, specifier) === 'src/presentation/app.ts'),
      )
      .map(({ file }) => file);
    expect(importers).toEqual(['src/main.ts']);
  });
});
