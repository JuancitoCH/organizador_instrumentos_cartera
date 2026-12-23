/**
 * Browser download helper for encrypted `.cartera` files.
 *
 * The payload stays in memory: no storage API is touched. The object URL is
 * revoked on a later task because revoking it in the same tick as the click
 * can cancel the download in some browsers.
 */

export const CARTERA_MIME = 'application/vnd.cartera+json';
const REVOKE_DELAY_MS = 1000;

export function downloadCartera(fileName: string, text: string): void {
  downloadText(fileName, text, CARTERA_MIME);
}

/** The text carries its own BOM. The file is not encrypted. */
export function downloadCsv(fileName: string, text: string): void {
  downloadText(fileName, text, 'text/csv;charset=utf-8');
}

function downloadText(fileName: string, text: string, type: string): void {
  const blob = new Blob([text], { type });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');

  anchor.href = url;
  anchor.download = fileName;
  anchor.rel = 'noopener';
  anchor.style.display = 'none';

  document.body.appendChild(anchor);
  try {
    anchor.click();
  } finally {
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), REVOKE_DELAY_MS);
  }
}
