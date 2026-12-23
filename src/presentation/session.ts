/**
 * In-memory session for the open `.cartera` file.
 *
 * The session owns the decrypted document, the optional passphrase (null for
 * unprotected files), the file name, and
 * the derived dashboard. The passphrase lives only in this private instance:
 * nothing is written to `localStorage`, `sessionStorage`, or the DOM. Encryption
 * and validation stay in the storage layer; this module only orchestrates them.
 */

import type { PriceQuote } from '../domain/types';
import {
  CarteraError,
  carteraProtection,
  createEmptyCartera,
  decryptCartera,
  encryptCartera,
  parsePlainCartera,
  serializePlainCartera,
  touchCartera,
  validatePassphrase,
  validateCarteraDocument,
  type CarteraDocument,
} from '../infrastructure/persistence/cartera-file';
import { buildDashboard, type Dashboard } from '../application/queries/dashboard';
import {
  applyMarketRefresh,
  type MarketRefreshOptions,
  type MarketRefreshResult,
} from '../application/use-cases/market-refresh';
import {
  applyOperation,
  deleteOperation,
  updateOperation,
  type OperationInput,
  type OperationOptions,
} from '../application/use-cases/operations';
import {
  applyPayout,
  deletePayout,
  updatePayout,
  type PayoutInput,
  type PayoutOptions,
} from '../application/use-cases/payouts';
import {
  applyValuation as applyValuationOperation,
  type ValuationInput,
  type ValuationOptions,
} from '../application/use-cases/valuation';

const CARTERA_EXTENSION = '.cartera';

export interface OpenCarteraSessionOptions {
  fileName: string;
  fileText: string;
  /** Required for encrypted files; ignored for unencrypted ones. */
  passphrase?: string | undefined;
}

export interface CreateCarteraClock {
  toISOString(): string;
  getFullYear(): number;
  getMonth(): number;
  getDate(): number;
}

export interface CreateCarteraSessionOptions {
  fileName: string;
  /** `null` creates an unprotected (unencrypted) portfolio. */
  passphrase: string | null;
  now?: Date | CreateCarteraClock;
}

export interface SaveCarteraSessionResult {
  fileName: string;
  text: string;
}

export interface PreparedCarteraSave extends SaveCarteraSessionResult {
  document: CarteraDocument;
  dashboard: Dashboard;
  /** The open document and protection this save was made from. */
  source: CarteraDocument;
  protected: boolean;
}

export interface SessionMarketRefreshResult extends MarketRefreshResult {
  dashboard: Dashboard;
}

export class CarteraSession {
  private constructor(
    private document: CarteraDocument,
    private passphrase: string | null,
    private fileName: string,
    private dirty: boolean,
    private dashboard: Dashboard,
    /** Protection of the file on disk: null when no file has been written or read yet. */
    private savedProtected: boolean | null = null,
  ) {}

  /**
   * Creates a dirty in-memory session for a new empty portfolio. The document
   * is never serialized until `save()` encrypts and returns it.
   */
  static create(options: CreateCarteraSessionOptions): CarteraSession {
    const now = options.now ?? new Date();
    const document = createEmptyCartera(now.toISOString(), localDate(now));
    const fileName = withCarteraExtension(options.fileName);
    const dashboard = buildDashboard(document, { fileName, dirty: true });

    return new CarteraSession(document, options.passphrase, fileName, true, dashboard);
  }

  static async open(options: OpenCarteraSessionOptions): Promise<CarteraSession> {
    let document: CarteraDocument;
    let passphrase: string | null = null;
    if (carteraProtection(options.fileText) === 'none') {
      document = parsePlainCartera(options.fileText);
    } else {
      if (!options.passphrase) {
        throw new CarteraError('PASSPHRASE_TOO_WEAK', 'A passphrase is required to open this file.');
      }
      document = await decryptCartera(options.fileText, options.passphrase);
      passphrase = options.passphrase;
    }
    const dashboard = buildDashboard(document, {
      fileName: options.fileName,
      dirty: false,
    });

    return new CarteraSession(
      document,
      passphrase,
      options.fileName,
      false,
      dashboard,
      passphrase !== null,
    );
  }

  /** True when saves are encrypted with a passphrase. */
  isProtected(): boolean {
    return this.passphrase !== null;
  }

  /**
   * Protection change waiting for a save: `protect` or `remove` when the next
   * save will differ from the file on disk, `null` otherwise (including new
   * portfolios that were never saved).
   */
  pendingProtectionChange(): 'protect' | 'remove' | null {
    if (this.savedProtected === null || this.savedProtected === (this.passphrase !== null)) {
      return null;
    }
    return this.passphrase !== null ? 'protect' : 'remove';
  }

  /** True when the file on disk is unencrypted (or was never written and will be). */
  isPlainOnDisk(): boolean {
    return this.savedProtected === null ? this.passphrase === null : !this.savedProtected;
  }

  /** Adds or replaces the passphrase; the next save is encrypted. */
  setPassphrase(passphrase: string): void {
    validatePassphrase(passphrase);
    this.passphrase = passphrase;
    this.markDirty();
  }

  /** Drops the passphrase; the next save is written unencrypted. */
  removePassphrase(): void {
    this.passphrase = null;
    this.markDirty();
  }

  private markDirty(): void {
    this.dirty = true;
    this.dashboard = buildDashboard(this.document, { fileName: this.fileName, dirty: true });
  }

  getDashboard(): Dashboard {
    return this.dashboard;
  }

  getFileName(): string {
    return this.fileName;
  }

  getDocument(): Readonly<CarteraDocument> {
    return this.document;
  }

  isDirty(): boolean {
    return this.dirty;
  }

  /**
   * Applies one operation to the open document and rebuilds the dashboard.
   *
   * Everything is computed before the session is touched: a failed operation
   * throws and leaves the document, dashboard, and dirty flag unchanged. A
   * successful operation marks the session dirty and returns the new dashboard.
   */
  recordOperation(input: OperationInput, options: OperationOptions = {}): Dashboard {
    const result = applyOperation(this.document, input, options);
    const dashboard = buildDashboard(result.document, { fileName: this.fileName, dirty: true });

    this.document = result.document;
    this.dashboard = dashboard;
    this.dirty = true;

    return dashboard;
  }

  /** Replaces one lot and rebuilds the dashboard atomically. */
  updateOperation(
    lotId: string,
    input: OperationInput,
    options: OperationOptions = {},
  ): Dashboard {
    const result = updateOperation(this.document, lotId, input, options);
    const dashboard = buildDashboard(result.document, { fileName: this.fileName, dirty: true });

    this.document = result.document;
    this.dashboard = dashboard;
    this.dirty = true;

    return dashboard;
  }

  /** Deletes one lot and rebuilds the dashboard atomically. */
  deleteOperation(lotId: string, options: OperationOptions = {}): Dashboard {
    const result = deleteOperation(this.document, lotId, options);
    const dashboard = buildDashboard(result.document, { fileName: this.fileName, dirty: true });

    this.document = result.document;
    this.dashboard = dashboard;
    this.dirty = true;

    return dashboard;
  }

  /** Records one payout and rebuilds the dashboard atomically. */
  recordPayout(input: PayoutInput, options: PayoutOptions = {}): Dashboard {
    return this.commitDocument(applyPayout(this.document, input, options).document);
  }

  /** Replaces one payout and rebuilds the dashboard atomically. */
  updatePayout(payoutId: string, input: PayoutInput, options: PayoutOptions = {}): Dashboard {
    return this.commitDocument(updatePayout(this.document, payoutId, input, options).document);
  }

  /** Deletes one payout and rebuilds the dashboard atomically. */
  deletePayout(payoutId: string, options: PayoutOptions = {}): Dashboard {
    return this.commitDocument(deletePayout(this.document, payoutId, options).document);
  }

  private commitDocument(document: CarteraDocument): Dashboard {
    const dashboard = buildDashboard(document, { fileName: this.fileName, dirty: true });

    this.document = document;
    this.dashboard = dashboard;
    this.dirty = true;

    return dashboard;
  }

  /**
   * Applies one manual valuation, records its snapshot, and rebuilds the
   * dashboard.
   *
   * Everything is computed before the session is touched: a failed valuation
   * throws and leaves the document, dashboard, and dirty flag unchanged. A
   * successful valuation marks the session dirty and returns the new
   * dashboard.
   */
  applyValuation(input: ValuationInput, options: ValuationOptions = {}): Dashboard {
    const result = applyValuationOperation(this.document, input, options);
    const dashboard = buildDashboard(result.document, { fileName: this.fileName, dirty: true });

    this.document = result.document;
    this.dashboard = dashboard;
    this.dirty = true;

    return dashboard;
  }

  /**
   * Applies live Data912 quotes, records the refresh snapshot, and rebuilds the
   * dashboard atomically. Missing quotes do not delete stored prices; the
   * returned ids tell the UI which holdings kept an older quote.
   */
  refreshMarket(
    quotes: readonly PriceQuote[],
    options: MarketRefreshOptions,
  ): SessionMarketRefreshResult {
    const result = applyMarketRefresh(this.document, quotes, options);
    const dashboard = buildDashboard(result.document, {
      fileName: this.fileName,
      dirty: true,
    });

    this.document = result.document;
    this.dashboard = dashboard;
    this.dirty = true;

    return { ...result, dashboard };
  }

  /** Persists the stale-price threshold in the document and rebuilds the view. */
  setStalePriceDays(days: number): Dashboard {
    if (!Number.isInteger(days) || days < 1 || days > 365) {
      throw new RangeError('stalePriceDays must be an integer between 1 and 365.');
    }

    const document = validateCarteraDocument({
      ...this.document,
      settings: { ...this.document.settings, stalePriceDays: days },
    });
    const dashboard = buildDashboard(document, {
      fileName: this.fileName,
      dirty: true,
    });

    this.document = document;
    this.dashboard = dashboard;
    this.dirty = true;

    return dashboard;
  }

  /**
   * Encrypts the next save without mutating the session. The caller must
   * commit only after the file has been delivered, so a failed download or
   * write cannot leave a clean session with no file.
   *
   * `savedAs` is the name of the file being written in place; without it the
   * session name gets the `.cartera` extension for the download.
   */
  async prepareSave(savedAs?: string): Promise<PreparedCarteraSave> {
    const source = this.document;
    const isProtected = this.passphrase !== null;
    const document = touchCartera(source);
    const fileName = savedAs ?? withCarteraExtension(this.fileName);
    const dashboard = buildDashboard(document, { fileName, dirty: false });
    const text =
      this.passphrase === null
        ? serializePlainCartera(document)
        : await encryptCartera(document, { passphrase: this.passphrase });

    return { document, dashboard, fileName, text, source, protected: isProtected };
  }

  commitSave(prepared: PreparedCarteraSave): SaveCarteraSessionResult {
    this.fileName = prepared.fileName;
    this.savedProtected = prepared.protected;
    // A change made while the file was being written (a market refresh that
    // was still in flight) is not in it: keep it and stay dirty.
    if (this.document === prepared.source && prepared.protected === (this.passphrase !== null)) {
      this.document = prepared.document;
      this.dirty = false;
      this.dashboard = prepared.dashboard;
    } else {
      this.markDirty();
    }

    return { fileName: prepared.fileName, text: prepared.text };
  }

  async save(): Promise<SaveCarteraSessionResult> {
    return this.commitSave(await this.prepareSave());
  }
}

function localDate(date: CreateCarteraClock): string {
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

export function withCarteraExtension(fileName: string): string {
  return fileName.toLowerCase().endsWith(CARTERA_EXTENSION)
    ? fileName
    : `${fileName}${CARTERA_EXTENSION}`;
}
