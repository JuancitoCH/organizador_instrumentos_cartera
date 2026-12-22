// @vitest-environment happy-dom
import { TEST_PASSPHRASE } from './support/passphrase';
import { webcrypto } from 'node:crypto';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  carteraProtection,
  createEmptyCartera,
  decryptCartera,
  serializePlainCartera,
} from '../src/infrastructure/persistence/cartera-file';
import { mountApp, type AppHandle } from '../src/presentation/app';

const AS_OF = '2026-10-28';
const PASSPHRASE = TEST_PASSPHRASE;

let root: HTMLElement;
let handle: AppHandle | null = null;
let blobs: Blob[] = [];
let restoreDownload: (() => void) | null = null;

beforeAll(() => {
  if (globalThis.crypto?.subtle === undefined) {
    vi.stubGlobal('crypto', webcrypto);
  }
});

beforeEach(() => {
  document.body.innerHTML = '<div id="app"></div>';
  root = document.getElementById('app') as HTMLElement;
  window.localStorage.clear();
  handle = mountApp(root, { today: AS_OF });
  blobs = [];
  const create = vi.fn((blob: Blob) => {
    blobs.push(blob);
    return 'blob:cartera';
  });
  const origCreate = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');
  const origRevoke = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL');
  const origClick = Object.getOwnPropertyDescriptor(HTMLAnchorElement.prototype, 'click');
  Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: create });
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() });
  Object.defineProperty(HTMLAnchorElement.prototype, 'click', {
    configurable: true,
    value() {},
  });
  restoreDownload = () => {
    for (const [target, key, desc] of [
      [URL, 'createObjectURL', origCreate],
      [URL, 'revokeObjectURL', origRevoke],
      [HTMLAnchorElement.prototype, 'click', origClick],
    ] as const) {
      if (desc) Object.defineProperty(target, key, desc);
      else Reflect.deleteProperty(target, key);
    }
  };
});

afterEach(() => {
  handle?.destroy();
  handle = null;
  restoreDownload?.();
  vi.restoreAllMocks();
  document.body.innerHTML = '';
  window.localStorage.clear();
});

function click(action: string): void {
  const element = root.querySelector<HTMLElement>(`[data-action="${action}"]`);
  expect(element).not.toBeNull();
  element?.click();
}

function submit(formId: string): void {
  root
    .querySelector<HTMLFormElement>(`#${formId}`)
    ?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
}

function setValue(name: string, value: string): void {
  const input = root.querySelector<HTMLInputElement>(`[name="${name}"]`);
  expect(input).not.toBeNull();
  if (input) input.value = value;
}

function toggleProtect(): void {
  const box = root.querySelector<HTMLInputElement>('[name="protect"]');
  expect(box).not.toBeNull();
  if (!box) return;
  box.checked = !box.checked;
  box.dispatchEvent(new Event('change', { bubbles: true }));
}

function toastText(): string {
  return root.querySelector('[role="status"]')?.textContent ?? '';
}

async function createPlain(): Promise<void> {
  click('create-file');
  toggleProtect();
  setValue('fileName', 'libre');
  submit('create-form');
  await vi.waitFor(() => expect(handle?.getState().view).toBe('real'));
}

async function saveAndRead(): Promise<string> {
  const before = blobs.length;
  click('save-file');
  await vi.waitFor(() => expect(blobs.length).toBe(before + 1));
  return blobs[before]!.text();
}

async function selectFile(text: string): Promise<void> {
  const input = root.querySelector<HTMLInputElement>('[data-file-input]');
  const file = { name: 'x.cartera', size: text.length, text: async () => text };
  Object.defineProperty(input, 'files', { value: [file], configurable: true });
  input?.dispatchEvent(new Event('change', { bubbles: true }));
}

describe('create without passphrase', () => {
  it('toggles protection in place and keeps typed passphrases', () => {
    click('create-file');
    setValue('passphrase', PASSPHRASE);
    setValue('passphraseConfirm', PASSPHRASE);
    const form = root.querySelector('#create-form');
    const hint = root.querySelector('#create-protect-hint');

    toggleProtect();
    expect(root.querySelector('#create-form')).toBe(form);
    expect(root.querySelector('#create-protect-hint')).toBe(hint);
    expect(root.querySelector('[data-protect-field]')?.hasAttribute('hidden')).toBe(true);
    expect(hint?.textContent).toContain('Sin passphrase');

    toggleProtect();
    expect(root.querySelector('[data-protect-field]')?.hasAttribute('hidden')).toBe(false);
    expect(root.querySelector<HTMLInputElement>('[name="passphrase"]')?.disabled).toBe(false);
    expect(root.querySelector<HTMLInputElement>('[name="passphrase"]')?.value).toBe(PASSPHRASE);
    expect(root.querySelector<HTMLInputElement>('[name="passphraseConfirm"]')?.value).toBe(PASSPHRASE);
    expect(hint?.textContent).not.toContain('Sin passphrase');
  });

  it('shows the protect checkbox checked, then hides and disables the fields', () => {
    click('create-file');
    const box = root.querySelector<HTMLInputElement>('[name="protect"]');
    expect(box?.checked).toBe(true);
    expect(root.querySelector('#create-protect-hint')?.textContent).not.toContain('Sin passphrase');

    toggleProtect();
    expect(root.querySelector<HTMLInputElement>('[name="passphrase"]')?.disabled).toBe(true);
    expect(root.querySelector<HTMLInputElement>('[name="passphraseConfirm"]')?.disabled).toBe(true);
    expect(root.querySelector('#create-protect-hint')?.textContent).toContain(
      'Sin passphrase, cualquiera que tenga el archivo puede leer tu cartera.',
    );
  });

  it('creates and saves a plain envelope, with the badge visible', async () => {
    await createPlain();
    expect(root.querySelector('[data-unprotected-badge]')?.textContent).toContain(
      'Sin passphrase',
    );

    const text = await saveAndRead();
    expect(carteraProtection(text)).toBe('none');
    expect(JSON.parse(text).encryption).toBe('none');
  });

  it('keeps requiring a valid passphrase when protection stays on', () => {
    click('create-file');
    setValue('fileName', 'x');
    setValue('passphrase', 'short');
    setValue('passphraseConfirm', 'short');
    submit('create-form');
    expect(root.querySelector('#create-passphrase-error')?.textContent).toBe(
      'La passphrase debe tener al menos 8 caracteres.',
    );
    expect(handle?.getState().view).not.toBe('real');
  });

  it('shows no badge for a protected session', async () => {
    click('create-file');
    setValue('fileName', 'seguro');
    setValue('passphrase', PASSPHRASE);
    setValue('passphraseConfirm', PASSPHRASE);
    submit('create-form');
    await vi.waitFor(() => expect(handle?.getState().view).toBe('real'));
    expect(root.querySelector('[data-unprotected-badge]')).toBeNull();
  });
});

describe('open a plain file', () => {
  it('skips the unlock drawer', async () => {
    const text = serializePlainCartera(createEmptyCartera('2026-10-28T12:00:00.000Z'));
    await selectFile(text);
    await vi.waitFor(() => expect(handle?.getState().view).toBe('real'));
    expect(root.querySelector('#unlock-form')).toBeNull();
    expect(root.querySelector('[data-unprotected-badge]')).not.toBeNull();
    expect(toastText()).toContain('Abriste un archivo sin passphrase');
    expect(toastText()).toContain('Podés protegerlo en Ajustes.');
  });

  it('shows a toast for a file that is not a cartera', async () => {
    await selectFile('{"hola":1}');
    await vi.waitFor(() => expect(toastText()).toContain('El archivo no es una cartera válida.'));
    expect(handle?.getState().view).toBe('empty');
  });
});

describe('protection settings', () => {
  it('adds a passphrase from settings and saves an encrypted file', async () => {
    await createPlain();
    click('open-settings');
    expect(root.querySelector('#protect-form')).not.toBeNull();

    setValue('passphrase', 'short');
    setValue('passphraseConfirm', 'short');
    submit('protect-form');
    expect(root.querySelector('#protect-passphrase-error')?.textContent).toBe(
      'La passphrase debe tener al menos 8 caracteres.',
    );

    setValue('passphrase', PASSPHRASE);
    setValue('passphraseConfirm', PASSPHRASE);
    submit('protect-form');
    expect(toastText()).toContain('Guardá el archivo para aplicar el cambio.');
    expect(root.querySelector('[data-unprotected-badge]')).toBeNull();
    expect(root.querySelector('[data-action="remove-passphrase"]')).not.toBeNull();

    click('close-drawer');
    const text = await saveAndRead();
    expect(carteraProtection(text)).toBe('encrypted');
    await expect(decryptCartera(text, 'wrong passphrase!')).rejects.toBeDefined();
    await expect(decryptCartera(text, PASSPHRASE)).resolves.toBeDefined();
  });

  it('removes the passphrase only after a second confirming click', async () => {
    click('create-file');
    setValue('fileName', 'seguro');
    setValue('passphrase', PASSPHRASE);
    setValue('passphraseConfirm', PASSPHRASE);
    submit('create-form');
    await vi.waitFor(() => expect(handle?.getState().view).toBe('real'));

    click('open-settings');
    const button = (): HTMLElement | null =>
      root.querySelector('[data-action="remove-passphrase"]');
    expect(button()?.textContent).toBe('Quitar passphrase');
    click('remove-passphrase');
    expect(button()?.textContent).toBe('Confirmar: quitar passphrase');
    expect(handle?.getState().sessionProtected).toBe(true);

    // Closing the drawer resets the armed state.
    click('close-drawer');
    click('open-settings');
    expect(button()?.textContent).toBe('Quitar passphrase');

    click('remove-passphrase');
    click('remove-passphrase');
    expect(toastText()).toContain('Guardá el archivo para aplicar el cambio.');
    expect(handle?.getState().sessionProtected).toBe(false);
    expect(root.querySelector('[data-unprotected-badge]')).not.toBeNull();

    click('close-drawer');
    const text = await saveAndRead();
    expect(carteraProtection(text)).toBe('none');
  });
});

describe('pending protection change', () => {
  const rail = (): string => root.querySelector('[data-protection-pending]')?.textContent ?? '';
  const cifrado = (): string => root.querySelector('[data-encryption-status]')?.textContent ?? '';

  it('keeps the plain badge until an encrypted save replaces the plain file', async () => {
    const text = serializePlainCartera(createEmptyCartera('2026-10-28T12:00:00.000Z'));
    await selectFile(text);
    await vi.waitFor(() => expect(handle?.getState().view).toBe('real'));

    click('open-settings');
    setValue('passphrase', PASSPHRASE);
    setValue('passphraseConfirm', PASSPHRASE);
    submit('protect-form');
    expect(cifrado()).toBe('Se cifrará al guardar');
    expect(root.querySelector('[data-unprotected-badge]')).not.toBeNull();
    expect(rail()).toBe('Se cifrará al guardar');

    click('close-drawer');
    const saved = await saveAndRead();
    expect(carteraProtection(saved)).toBe('encrypted');
    expect(root.querySelector('[data-unprotected-badge]')).toBeNull();
    expect(rail()).toBe('');
    click('open-settings');
    expect(cifrado()).toBe('AES-256-GCM');
  });

  it('flags a pending removal until the plain save', async () => {
    click('create-file');
    setValue('fileName', 'seguro');
    setValue('passphrase', PASSPHRASE);
    setValue('passphraseConfirm', PASSPHRASE);
    submit('create-form');
    await vi.waitFor(() => expect(handle?.getState().view).toBe('real'));
    const first = await saveAndRead();
    expect(carteraProtection(first)).toBe('encrypted');

    click('open-settings');
    click('remove-passphrase');
    click('remove-passphrase');
    expect(cifrado()).toBe('Quedará sin cifrar al guardar');
    expect(rail()).toBe('Se quitará la passphrase al guardar');
    expect(root.querySelector('[data-unprotected-badge]')).toBeNull();

    click('close-drawer');
    const second = await saveAndRead();
    expect(carteraProtection(second)).toBe('none');
    expect(root.querySelector('[data-unprotected-badge]')).not.toBeNull();
    expect(rail()).toBe('');
    click('open-settings');
    expect(cifrado()).toBe('Sin cifrar');
  });
});
