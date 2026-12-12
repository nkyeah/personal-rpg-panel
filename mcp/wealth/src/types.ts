export interface WealthStoreOptions { vaultPath: string; now?: () => Date }
export const EXPENSE_CATEGORIES = ['餐饮', '交通', '购物', '学习', '娱乐', '医疗', '住宿', '订阅', '人情', '其他'] as const;
export type FinanceType = 'income' | 'expense';
export interface TransactionInput {
  type: FinanceType;
  amount: number | string;
  category?: string;
  detail?: string;
  source?: string;
  raw_data?: string;
}
export interface FinanceRecord {
  id: string;
  revision: number;
  date: string;
  path: string;
  index: number;
  type: FinanceType;
  amount: number;
  amount_minor: number;
  category: string;
  detail: string;
  source: string;
  raw_data: string;
}
export interface StoreIssue { code: string; path: string; message: string }
export interface WealthContext {
  vault_name: string;
  records_folder: string;
  records_exists: boolean;
  today: string;
  currency: 'CNY';
  schema_version: '1.2';
}
export interface RecordsQuery {
  date?: string;
  start_date?: string;
  end_date?: string;
  offset?: number;
  limit?: number;
  include_future?: boolean;
}
export interface RecordsResult {
  records: FinanceRecord[];
  total: number;
  offset: number;
  limit: number;
  next_offset: number | null;
  issues: StoreIssue[];
}
export interface RecordTransactionsInput { date: string; request_id: string; transactions: TransactionInput[] }
export interface UpdateTransactionInput {
  date: string;
  request_id: string;
  transaction_id: string;
  expected_revision: number;
  new_date?: string;
  changes: Partial<TransactionInput>;
}
export interface MutationReceipt { request_id: string; replayed: boolean; records: FinanceRecord[]; paths: string[] }
export interface SummaryQuery { start_date?: string; end_date?: string; include_future?: boolean }
export interface SummaryResult {
  start_date: string;
  end_date: string;
  currency: 'CNY';
  income_minor: number;
  expense_minor: number;
  net_minor: number;
  average_daily_expense_minor: number;
  recorded_days: number;
  calendar_days: number;
  missing_days: number;
  coverage: number;
  transaction_count: number;
  issues: StoreIssue[];
}
export class WealthStoreError extends Error {
  constructor(public readonly code: string, message: string) { super(message); this.name = 'WealthStoreError'; }
}
