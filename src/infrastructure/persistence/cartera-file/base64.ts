/**
 * Base64 helpers for the `.cartera` envelope.
 *
 * Uses the standard `btoa`/`atob` available in browsers and Node 24. The
 * implementation never depends on Node's `Buffer`, so the same code ships in
 * the single browser HTML build.
 */

/** Keeps `String.fromCharCode` below engine argument limits on large payloads. */
const CHUNK_SIZE = 0x8000;

/** Encodes bytes as standard base64. */
export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += CHUNK_SIZE) {
    const chunk = bytes.subarray(offset, offset + CHUNK_SIZE);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

/**
 * Decodes standard base64.
 *
 * Throws on malformed input; the envelope layer maps the failure to
 * `INVALID_PAYLOAD` without exposing decoder details.
 */
export function base64ToBytes(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}
