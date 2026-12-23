/**
 * File System Access adapter: open a `.cartera` file and write back to it (D28).
 *
 * Only Chromium browsers ship the pickers; everywhere else the app keeps the
 * file input and `download.ts`. Handles are returned to the caller and never
 * stored here or persisted.
 */

import { CARTERA_MIME } from './download';

/** The part of `FileSystemFileHandle` the app uses. */
export interface CarteraFileHandle {
  readonly name: string;
  getFile(): Promise<File>;
  createWritable(): Promise<{
    write(data: Blob): Promise<void>;
    close(): Promise<void>;
    abort(): Promise<void>;
  }>;
}

interface PickerType {
  description: string;
  accept: Record<string, string[]>;
}

interface PickerScope {
  showOpenFilePicker?: (options: { types: PickerType[] }) => Promise<CarteraFileHandle[]>;
  showSaveFilePicker?: (options: {
    types: PickerType[];
    suggestedName: string;
  }) => Promise<CarteraFileHandle>;
}

const CARTERA_TYPE: PickerType = {
  description: 'Cartera',
  accept: { [CARTERA_MIME]: ['.cartera'] },
};
const JSON_TYPE: PickerType = {
  description: 'JSON',
  accept: { 'application/json': ['.json'] },
};

const scope = (): PickerScope => window as unknown as PickerScope;

export function supportsFilePickers(): boolean {
  return (
    typeof scope().showOpenFilePicker === 'function' &&
    typeof scope().showSaveFilePicker === 'function'
  );
}

/** Null when the user cancels. */
export async function pickOpenHandle(): Promise<CarteraFileHandle | null> {
  const handles = await unlessCancelled(() =>
    scope().showOpenFilePicker!({ types: [CARTERA_TYPE, JSON_TYPE] }),
  );
  return handles?.[0] ?? null;
}

/** Null when the user cancels. */
export function pickSaveHandle(suggestedName: string): Promise<CarteraFileHandle | null> {
  return unlessCancelled(() =>
    scope().showSaveFilePicker!({ types: [CARTERA_TYPE], suggestedName }),
  );
}

/** The file keeps its previous content unless every step succeeds. */
export async function writeCarteraFile(handle: CarteraFileHandle, text: string): Promise<void> {
  const writable = await handle.createWritable();
  try {
    await writable.write(new Blob([text], { type: CARTERA_MIME }));
    await writable.close();
  } catch (error) {
    await writable.abort().catch(() => undefined);
    throw error;
  }
}

async function unlessCancelled<T>(pick: () => Promise<T>): Promise<T | null> {
  try {
    return await pick();
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') return null;
    throw error;
  }
}
