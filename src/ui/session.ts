/**
 * In-memory session for the open `.cartera` file.
 *
 * The session owns the decrypted document, the passphrase, the file name, and
 * the derived dashboard. The passphrase lives only in this private instance:
 * nothing is written to `localStorage`, `sessionStorage`, or the DOM. Encryption
 * and validation stay in the storage layer; this module only orchestrates them.
 */

import type { PriceQuote } from '../engine/types';
import {
  createEmptyCartera,
  decryptCartera,
  encryptCartera,
  touchCartera,
  validateCarteraDocument,
  type CarteraDocument,
} from '../storage';
import { buildDashboard, type Dashboard } from './dashboard';
import {
  applyMarketRefresh,
  type MarketRefreshOptions,
  type MarketRefreshResult,
} from './market-refresh';
import {
  applyOperation,
  deleteOperation,
  updateOperation,
  type OperationInput,
  type OperationOptions,
} from './operations';
import {
  applyValuation as applyValuationOperation,
  type ValuationInput,
  type ValuationOptions,
} from './valuation';

const CARTERA_EXTENSION = '.cartera';

export interface OpenCarteraSessionOptions {
  fileName: string;
  fileText: string;
  passphrase: string;
}

export interface CreateCarteraClock {
  toISOString(): string;
  getFullYear(): number;
  getMonth(): number;
  getDate(): number;
}

export interface CreateCarteraSessionOptions {
  fileName: string;
  passphrase: string;
  now?: Date | CreateCarteraClock;
}

export interface SaveCarteraSessionResult {
  fileName: string;
  text: string;
}

export interface PreparedCarteraSave extends SaveCarteraSessionResult {
  document: CarteraDocument;
  dashboard: Dashboard;
}

export interface SessionMarketRefreshResult extends MarketRefreshResult {
  dashboard: Dashboard;
}

export class CarteraSession {
  private constructor(
    private document: CarteraDocument,
    private readonly passphrase: string,
    private fileName: string,
    private dirty: boolean,
    private dashboard: Dashboard,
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
    const document = await decryptCartera(options.fileText, options.passphrase);
    const dashboard = buildDashboard(document, {
      fileName: options.fileName,
      dirty: false,
    });

    return new CarteraSession(
      document,
      options.passphrase,
      options.fileName,
      false,
      dashboard,
    );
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
   * commit only after the download has been initiated, so a failed download
   * cannot leave a clean session with no delivered file.
   */
  async prepareSave(): Promise<PreparedCarteraSave> {
    const document = touchCartera(this.document);
    const fileName = withCarteraExtension(this.fileName);
    const dashboard = buildDashboard(document, { fileName, dirty: false });
    const text = await encryptCartera(document, { passphrase: this.passphrase });

    return { document, dashboard, fileName, text };
  }

  commitSave(prepared: PreparedCarteraSave): SaveCarteraSessionResult {
    this.document = prepared.document;
    this.fileName = prepared.fileName;
    this.dirty = false;
    this.dashboard = prepared.dashboard;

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

function withCarteraExtension(fileName: string): string {
  return fileName.toLowerCase().endsWith(CARTERA_EXTENSION)
    ? fileName
    : `${fileName}${CARTERA_EXTENSION}`;
}
