// @vitest-environment happy-dom
/** Save in place through the File System Access API (D28). */
import { TEST_PASSPHRASE } from './support/passphrase';
import { webcrypto } from 'node:crypto';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createEmptyCartera,
  parsePlainCartera,
  serializePlainCartera,
} from '../src/infrastructure/persistence/cartera-file';
import { mountApp, type AppHandle } from '../src/presentation/app';
import { CarteraSession } from '../src/presentation/session';

const NOW = '2026-10-28T12:00:00.000Z';
const FILE_TEXT = serializePlainCartera(createEmptyCartera(NOW));

let root: HTMLElement;
let handle: AppHandle;

interface FakeHandle {
  name: string;
  written: Blob[];
  failWrite: boolean;
  getFile: () => Promise<File>;
  createWritable: () => Promise<{
    write: (data: Blob) => Promise<void>;
    close: () => Promise<void>;
    abort: () => Promise<void>;
  }>;
}

function fakeHandle(name: string, text = FILE_TEXT): FakeHandle {
  const fake: FakeHandle = {
    name,
    written: [],
    failWrite: false,
    getFile: () => Promise.resolve(new File([text], name)),
    createWritable: () => {
      let pending: Blob | null = null;
      return Promise.resolve({
        write: (data: Blob) => {
          if (fake.failWrite) return Promise.reject(new DOMException('no', 'NotAllowedError'));
          pending = data;
          return Promise.resolve();
        },
        close: () => {
          if (pending) fake.written.push(pending);
          return Promise.resolve();
        },
        abort: () => Promise.resolve(),
      });
    },
  };
  return fake;
}

const cancelled = (): Promise<never> =>
  Promise.reject(new DOMException('cancelled', 'AbortError'));

const openPicker = vi.fn<() => Promise<FakeHandle[]>>();
const savePicker = vi.fn<(options: { suggestedName: string }) => Promise<FakeHandle>>();

const click = (selector: string): void => {
  const element = root.querySelector<HTMLElement>(selector);
  if (!element) throw new Error(`missing ${selector}`);
  element.click();
};
const action = (name: string): void => click(`[data-action="${name}"]`);
const toast = (): string => root.querySelector('[data-toast]')?.textContent ?? '';
const dirty = (): boolean | undefined => handle.getState().dashboard?.dirty;
const idle = (): Promise<unknown> =>
  vi.waitFor(() => expect(handle.getState().busy).toBe(false));

function createPortfolio(): void {
  action('create-file');
  click('[name="protect"]');
  root.querySelector<HTMLFormElement>('#create-form')!.requestSubmit();
}

async function openWith(file: FakeHandle): Promise<void> {
  openPicker.mockResolvedValueOnce([file]);
  action('open-file');
  await vi.waitFor(() => expect(handle.getState().view).toBe('real'));
  await idle();
}

/** A change that leaves the session dirty. */
function touch(): void {
  action('open-settings');
  const input = root.querySelector<HTMLInputElement>('[data-setting-stale]')!;
  input.value = '30';
  input.dispatchEvent(new Event('change', { bubbles: true }));
  action('close-drawer');
}

async function save(): Promise<void> {
  action('save-file');
  await vi.waitFor(() => expect(toast()).toBe('Cartera guardada.'));
}

function pressSave(init: KeyboardEventInit): KeyboardEvent {
  const event = new KeyboardEvent('keydown', {
    key: 's',
    bubbles: true,
    cancelable: true,
    ...init,
  });
  root.dispatchEvent(event);
  return event;
}

beforeAll(() => {
  if (globalThis.crypto?.subtle === undefined) vi.stubGlobal('crypto', webcrypto);
});

beforeEach(() => {
  openPicker.mockReset();
  savePicker.mockReset();
  vi.stubGlobal('showOpenFilePicker', openPicker);
  vi.stubGlobal('showSaveFilePicker', savePicker);
  document.body.innerHTML = '<div id="root"></div>';
  root = document.getElementById('root')!;
  handle = mountApp(root);
});

afterEach(() => {
  handle.destroy();
});

describe('save in place', () => {
  it('writes back to the opened file without asking again', async () => {
    const file = fakeHandle('mia.cartera');
    await openWith(file);
    touch();
    await save();

    expect(savePicker).not.toHaveBeenCalled();
    expect(file.written).toHaveLength(1);
    expect(dirty()).toBe(false);
    const saved = parsePlainCartera(await file.written[0]!.text());
    expect(saved.settings.stalePriceDays).toBe(30);
    expect(await file.written[0]!.text()).toBe(serializePlainCartera(saved));
    expect(file.written[0]!.type).toBe('application/vnd.cartera+json');
  });

  it('asks once where to save a new portfolio and takes the chosen name', async () => {
    const file = fakeHandle('elegido.cartera');
    savePicker.mockResolvedValueOnce(file);
    createPortfolio();
    await save();
    touch();
    pressSave({ ctrlKey: true });
    await vi.waitFor(() => expect(file.written).toHaveLength(2));
    await idle();

    expect(savePicker).toHaveBeenCalledTimes(1);
    expect(savePicker.mock.calls[0]![0].suggestedName).toBe('mi-cartera.cartera');
    expect(handle.getState().selectedFileName).toBe('elegido.cartera');
  });

  it('stays silent and dirty when a picker is cancelled', async () => {
    openPicker.mockImplementationOnce(cancelled);
    action('open-file');
    await vi.waitFor(() => expect(openPicker).toHaveBeenCalled());
    expect(handle.getState().view).toBe('empty');
    expect(toast()).toBe('');

    createPortfolio();
    savePicker.mockImplementationOnce(cancelled);
    action('save-file');
    await idle();

    expect(dirty()).toBe(true);
    expect(toast()).toBe('');
  });

  it('stays dirty when writing fails and asks where to save next time', async () => {
    const file = fakeHandle('mia.cartera');
    const other = fakeHandle('otra.cartera');
    await openWith(file);
    touch();
    file.failWrite = true;
    action('save-file');
    await vi.waitFor(() =>
      expect(toast()).toBe(
        'No se pudo guardar en el archivo. Tocá Guardar de nuevo para elegir dónde.',
      ),
    );

    expect(dirty()).toBe(true);
    expect(file.written).toEqual([]);

    savePicker.mockResolvedValueOnce(other);
    await save();
    expect(other.written).toHaveLength(1);
  });

  it.each(['picker', 'write'])('downloads a copy when the save %s also fails', async (step) => {
    const downloads: string[] = [];
    URL.createObjectURL = vi.fn(() => 'blob:x');
    URL.revokeObjectURL = vi.fn();
    const spy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(function (this: HTMLAnchorElement) {
        downloads.push(this.download);
      });
    createPortfolio();
    const broken = fakeHandle('rota.cartera');
    broken.failWrite = true;
    if (step === 'picker') {
      savePicker.mockRejectedValueOnce(new DOMException('no', 'SecurityError'));
    } else savePicker.mockResolvedValueOnce(broken);
    action('save-file');
    await vi.waitFor(() =>
      expect(toast()).toBe('No se pudo escribir el archivo, así que se descargó una copia.'),
    );
    spy.mockRestore();

    expect(downloads).toHaveLength(1);
    expect(dirty()).toBe(false);
  });

  it('forgets the file after closing or creating another portfolio', async () => {
    const file = fakeHandle('mia.cartera');
    await openWith(file);
    action('open-settings');
    action('close-file');

    savePicker.mockImplementationOnce(cancelled);
    createPortfolio();
    action('save-file');
    await idle();

    expect(savePicker).toHaveBeenCalledTimes(1);
    expect(file.written).toEqual([]);
  });

  it('keeps the current file when the next one cannot be opened', async () => {
    const file = fakeHandle('mia.cartera');
    await openWith(file);
    openPicker.mockResolvedValueOnce([fakeHandle('rota.cartera', 'no')]);
    action('open-file');
    await vi.waitFor(() => expect(toast()).toBe('El archivo no es una cartera válida.'));
    touch();
    await save();

    expect(file.written).toHaveLength(1);
  });

  it('writes to the newly opened encrypted file after unlocking it', async () => {
    const { encryptCartera, decryptCartera } = await import(
      '../src/infrastructure/persistence/cartera-file'
    );
    const text = await encryptCartera(createEmptyCartera(NOW), {
      passphrase: TEST_PASSPHRASE,
      iterations: 100_000,
    });
    const first = fakeHandle('uno.cartera');
    const second = fakeHandle('dos.cartera', text);
    await openWith(first);
    openPicker.mockResolvedValueOnce([second]);
    action('open-file');
    await vi.waitFor(() => expect(handle.getState().drawer).toBe('unlock'));
    root.querySelector<HTMLInputElement>('[name="passphrase"]')!.value = TEST_PASSPHRASE;
    root.querySelector<HTMLFormElement>('#unlock-form')!.requestSubmit();
    await vi.waitFor(() => expect(handle.getState().selectedFileName).toBe('dos.cartera'));
    await idle();
    await save();

    expect(first.written).toEqual([]);
    await expect(decryptCartera(await second.written[0]!.text(), TEST_PASSPHRASE)).resolves.toBeTruthy();
  });
});

describe('save shortcut', () => {
  it.each([{ ctrlKey: true }, { metaKey: true }])('saves a real session with %o', async (init) => {
    const file = fakeHandle('mia.cartera');
    await openWith(file);

    expect(pressSave(init).defaultPrevented).toBe(true);
    await vi.waitFor(() => expect(file.written).toHaveLength(1));
  });

  it('leaves the browser shortcut alone without a real session', () => {
    expect(pressSave({ ctrlKey: true }).defaultPrevented).toBe(false);
  });

  it('does nothing while the guided tour is active', async () => {
    const file = fakeHandle('mia.cartera');
    await openWith(file);
    action('start-tour');
    const before = toast();

    expect(pressSave({ ctrlKey: true }).defaultPrevented).toBe(true);
    await idle();
    expect(toast()).toBe(before);
    expect(file.written).toEqual([]);
  });

  it('does not repaint over a form that is being filled', async () => {
    const file = fakeHandle('mia.cartera');
    await openWith(file);
    action('open-operation');

    expect(pressSave({ ctrlKey: true }).defaultPrevented).toBe(true);
    expect(toast()).toBe('Cerrá el panel para guardar.');
    expect(file.written).toEqual([]);
  });
});

describe('a change while the file is being written', () => {
  it('is kept and leaves the session dirty', async () => {
    const session = CarteraSession.create({ fileName: 'mia', passphrase: null });
    const prepared = await session.prepareSave();
    session.setStalePriceDays(30);
    session.commitSave(prepared);

    expect(session.isDirty()).toBe(true);
    expect(session.getDocument().settings.stalePriceDays).toBe(30);
  });
});
