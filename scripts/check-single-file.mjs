import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const distPath = fileURLToPath(new URL('../dist/', import.meta.url));
const htmlPath = join(distPath, 'index.html');

function fail(message) {
  console.error(`single-file check failed: ${message}`);
  process.exit(1);
}

async function collect(dist) {
  const entries = await readdir(dist, { withFileTypes: true });
  const files = [];

  for (const entry of entries) {
    const full = join(dist, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await collect(full)).map((child) => join(entry.name, child)));
    } else {
      files.push(entry.name);
    }
  }

  return files;
}

let html;
let files;

try {
  files = await collect(distPath);
  html = await readFile(htmlPath, 'utf8');
} catch (error) {
  fail(`cannot read dist/index.html (${error instanceof Error ? error.message : String(error)})`);
}

const extras = files.filter((file) => file !== 'index.html');
if (extras.length > 0) {
  fail(`dist must contain only index.html; found: ${extras.join(', ')}`);
}

const externalScript = /<script\b[^>]*\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
for (const match of html.matchAll(externalScript)) {
  const src = match[1] ?? match[2] ?? '';
  if (!src.startsWith('data:')) {
    fail(`external <script src> is not allowed: ${src}`);
  }
}

const externalLink = /<link\b[^>]*\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
for (const match of html.matchAll(externalLink)) {
  const href = match[1] ?? match[2] ?? '';
  if (!href.startsWith('data:')) {
    fail(`external <link href> is not allowed: ${href}`);
  }
}

if (!/<style[\s>]/i.test(html)) {
  fail('no inline <style> found');
}

if (!/<script(?![^>]*\bsrc\s*=)[^>]*>/i.test(html)) {
  fail('no inline <script> found');
}

const size = Buffer.byteLength(html, 'utf8');
console.log(`single-file check passed: dist/index.html (${size.toLocaleString('en-US')} bytes)`);
