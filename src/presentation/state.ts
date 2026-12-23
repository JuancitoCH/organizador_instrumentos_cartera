/** UI state shape shared by the DOM shell and the pure renderers. */

import type { Currency } from '../domain/types';
import type { Dashboard } from '../application/queries/dashboard';
import type { LedgerTab, PerformanceRange } from '../application/queries/performance';
import type {
  OperationCatalog,
  OperationDraft,
  OperationLedgerRow,
} from '../application/use-cases/operations';
import type {
  PayoutCatalogEntry,
  PayoutDraft,
  PayoutLedgerRow,
} from '../application/use-cases/payouts';
import type { ValuationDraft } from '../application/use-cases/valuation';
import type { HoldingsSort } from '../application/queries/holdings-sort';
import type { FciFundQuote } from '../infrastructure/market/argentinadatos';

export type View = 'empty' | 'demo' | 'real';
export type Theme = 'light' | 'dark' | 'system';
export type CompositionGroup = 'instrument' | 'type' | 'platform' | 'currency';
export type Drawer =
  | 'operation'
  | 'payout'
  | 'valuation'
  | 'settings'
  | 'unlock'
  | 'create'
  | null;
export type CreateField = 'fileName' | 'passphrase' | 'passphraseConfirm';
export type ProtectField = 'passphrase' | 'passphraseConfirm';

export interface ProtectError {
  field: ProtectField;
  message: string;
}

export interface CreateError {
  field: CreateField;
  message: string;
}

export type MarketStatus = 'idle' | 'loading' | 'success' | 'error';

export interface MarketQuoteRow {
  ticker: string;
  price: string;
  currency: Currency;
}

export interface MarketState {
  status: MarketStatus;
  asOf: string | null;
  updatedCount: number;
  missingCount: number;
  mep: string | null;
  ccl: string | null;
  message: string | null;
  quotes: MarketQuoteRow[];
}

export interface UiState {
  view: View;
  theme: Theme;
  drawer: Drawer;
  selectedFileName: string | null;
  dashboard: Dashboard | null;
  operationCatalog: OperationCatalog | null;
  /** ArgentinaDatos fund catalog, loaded on demand and cached for the session. */
  fciCatalog: FciFundQuote[];
  operationLedger: OperationLedgerRow[] | null;
  operationDraft: OperationDraft | null;
  operationEditLotId: string | null;
  /** Holdings that can receive a payout, rebuilt on every real-view paint. */
  payoutCatalog: PayoutCatalogEntry[] | null;
  payoutLedger: PayoutLedgerRow[] | null;
  payoutDraft: PayoutDraft | null;
  payoutEditId: string | null;
  valuationDraft: ValuationDraft | null;
  market: MarketState;
  busy: boolean;
  unlockError: string | null;
  pendingFileName: string | null;
  createFileName: string;
  createError: CreateError | null;
  /** Create drawer: whether the new file is encrypted with a passphrase. */
  createProtect: boolean;
  /** Whether the open real session is encrypted. Only meaningful in `real`. */
  sessionProtected: boolean;
  /** Protection change that the next save will apply to the file on disk. */
  protectionPending: 'protect' | 'remove' | null;
  /** Whether the file on disk is unencrypted. Only meaningful in `real`. */
  plainOnDisk: boolean;
  /** Settings: the first "remove passphrase" click is waiting for confirmation. */
  removePassphraseArmed: boolean;
  protectError: ProtectError | null;
  /** Active tab of the ledger sheet. */
  ledgerTab: LedgerTab;
  /** Period of the performance tab. */
  performanceRange: PerformanceRange;
  /** Order of the holdings table; null keeps the portfolio's order. */
  holdingsSort: HoldingsSort | null;
  compositionGroup: CompositionGroup;
  /** Text typed in the operations filter. */
  operationsFilter: string;
}

export const DEFAULT_CREATE_FILE_NAME = 'mi-cartera';

export function createMarketState(): MarketState {
  return {
    status: 'idle',
    asOf: null,
    updatedCount: 0,
    missingCount: 0,
    mep: null,
    ccl: null,
    message: null,
    quotes: [],
  };
}

export function createState(theme: Theme = 'system'): UiState {
  return {
    view: 'empty',
    theme,
    drawer: null,
    selectedFileName: null,
    dashboard: null,
    operationCatalog: null,
    fciCatalog: [],
    operationLedger: null,
    operationDraft: null,
    operationEditLotId: null,
    payoutCatalog: null,
    payoutLedger: null,
    payoutDraft: null,
    payoutEditId: null,
    valuationDraft: null,
    market: createMarketState(),
    busy: false,
    unlockError: null,
    pendingFileName: null,
    createFileName: DEFAULT_CREATE_FILE_NAME,
    createError: null,
    createProtect: true,
    sessionProtected: true,
    protectionPending: null,
    plainOnDisk: false,
    removePassphraseArmed: false,
    protectError: null,
    ledgerTab: 'holdings',
    performanceRange: 'all',
    holdingsSort: null,
    compositionGroup: 'instrument',
    operationsFilter: '',
  };
}
