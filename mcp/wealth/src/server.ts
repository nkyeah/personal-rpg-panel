import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { moneyMinor, validWealthDate } from '../../../src/wealth.js';
import { WealthStore } from './store.js';
import { EXPENSE_CATEGORIES, WealthStoreError } from './types.js';

const calendarDate = z.string().length(10).refine(validWealthDate, 'Use a real calendar date formatted YYYY-MM-DD.');
const text = z.string().max(4000);
const requiredText = text.min(1).refine(value => value.trim().length > 0, 'Supply nonempty text.');
const requestId = z.string().min(8).max(200).refine(value => value.trim().length >= 8, 'request_id needs at least eight non-whitespace characters.');
const amount = z.union([z.number().finite(), z.string()]).refine(value => {
  try { moneyMinor(value); return true; }
  catch { return false; }
}, 'Use a nonnegative CNY amount with at most two decimals and no currency symbol.');

const expense = z.object({
  type: z.literal('expense'), amount, category: z.enum(EXPENSE_CATEGORIES),
  detail: text.optional(), source: text.optional(), raw_data: requiredText,
}).strict();
const income = z.object({
  type: z.literal('income'), amount, source: requiredText, raw_data: requiredText,
  category: text.optional(), detail: text.optional(),
}).strict();
const queryFields = {
  start_date: calendarDate.optional().describe('Inclusive first calendar date.'),
  end_date: calendarDate.optional().describe('Inclusive last calendar date.'),
  include_future: z.boolean().optional().describe('Include explicitly recorded future dates. Defaults to false.'),
};
const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const issue = z.object({ code: z.string(), path: z.string(), message: z.string() });
const record = z.object({
  id: z.string(), revision: z.number().int().min(0), date: calendarDate, path: z.string(), index: z.number().int().min(0),
  type: z.enum(['income', 'expense']), amount: z.number().finite(), amount_minor: z.number().int().min(0),
  category: z.string(), detail: z.string(), source: z.string(), raw_data: z.string(),
});
const receipt = z.object({ request_id: z.string(), replayed: z.boolean(), records: z.array(record), paths: z.array(z.string()) });

async function result(action: () => Promise<object>): Promise<CallToolResult> {
  try {
    const value = await action();
    return { content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: { ...value } };
  } catch (error) {
    const failure = error instanceof WealthStoreError
      ? { code: error.code, message: error.message }
      : { code: 'INTERNAL_ERROR', message: 'The finance operation could not be completed. Check the vault location and filesystem permissions, then retry the same request.' };
    const value = { error: failure };
    return { isError: true, content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: value };
  }
}

export function createWealthServer(store: WealthStore): McpServer {
  const server = new McpServer({ name: 'personal-rpg-wealth', version: '0.1.0' });

  server.registerTool('wealth_get_context', {
    title: 'Wealth context',
    description: 'Read the vault name, configured records folder, local calendar date, currency and daily schema. The records folder follows the Personal RPG Panel settings for each operation.',
    inputSchema: z.object({}).strict(),
    outputSchema: z.object({
      vault_name: z.string(), records_folder: z.string(), records_exists: z.boolean(), today: calendarDate,
      currency: z.literal('CNY'), schema_version: z.literal('1.2'),
    }), annotations: readOnly,
  }, () => result(() => store.context()));

  server.registerTool('wealth_get_records', {
    title: 'Wealth records',
    description: 'Read individual finance transactions for an explicit date or inclusive date range. Results include stable transaction IDs and revisions for later edits, integer CNY minor units, pagination and any invalid-file issues. Separate recorded purchases remain separate.',
    inputSchema: z.object({
      date: calendarDate.optional().describe('Read one date. Use this field or a start_date/end_date range.'),
      ...queryFields,
      offset: z.number().int().min(0).optional().describe('Zero-based record offset, default 0.'),
      limit: z.number().int().min(1).max(500).optional().describe('Maximum records per page, default 100. Follow next_offset to read all records.'),
    }).strict(),
    outputSchema: z.object({
      records: z.array(record), total: z.number().int().min(0), offset: z.number().int().min(0),
      limit: z.number().int().min(1).max(500), next_offset: z.number().int().min(0).nullable(), issues: z.array(issue),
    }), annotations: readOnly,
  }, input => result(() => store.getRecords(input)));

  server.registerTool('wealth_get_summary', {
    title: 'Wealth summary',
    description: 'Read income, expenses and net cash flow for an inclusive calendar period in integer CNY minor units. Daily average spending includes every calendar day in the period, and coverage reports absent daily files separately from recorded empty days. Future dates require include_future.',
    inputSchema: z.object(queryFields).strict(),
    outputSchema: z.object({
      start_date: calendarDate, end_date: calendarDate, currency: z.literal('CNY'),
      income_minor: z.number().int().min(0), expense_minor: z.number().int().min(0), net_minor: z.number().int(),
      average_daily_expense_minor: z.number().int().min(0), recorded_days: z.number().int().min(0),
      calendar_days: z.number().int().min(1), missing_days: z.number().int().min(0), coverage: z.number().min(0).max(1),
      transaction_count: z.number().int().min(0), issues: z.array(issue),
    }), annotations: readOnly,
  }, input => result(() => store.getSummary(input)));

  server.registerTool('wealth_record_transactions', {
    title: 'Record wealth transactions',
    description: 'Append 1-100 explicitly dated CNY income or expense transactions while preserving the rest of each daily record. Preserve the original user quote in raw_data. Expenses use one of the ten listed Chinese categories and income needs source. Reuse the same request_id and payload when retrying a request so it is recorded once.',
    inputSchema: z.object({
      date: calendarDate.describe('The explicitly resolved transaction date. Resolve words such as today using wealth_get_context.'),
      request_id: requestId.describe('A unique ID for this logical write, kept identical across retries.'),
      transactions: z.array(z.discriminatedUnion('type', [expense, income])).min(1).max(100),
    }).strict(),
    outputSchema: receipt,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, input => result(() => store.recordTransactions(input)));

  server.registerTool('wealth_update_transaction', {
    title: 'Update a wealth transaction',
    description: 'Edit one existing transaction by its date, transaction_id and expected_revision from wealth_get_records. Supply only changed fields, preserving the original quote when it is unchanged. new_date moves the record across days. Reuse the same request_id and payload on retries; revision conflicts require reading the current record again.',
    inputSchema: z.object({
      date: calendarDate.describe('The current date of the record.'),
      request_id: requestId,
      transaction_id: z.string().min(1).max(200),
      expected_revision: z.number().int().min(0),
      new_date: calendarDate.optional(),
      changes: z.object({
        type: z.enum(['income', 'expense']).optional(), amount: amount.optional(),
        category: text.optional(), detail: text.optional(), source: text.optional(), raw_data: requiredText.optional(),
      }).strict().describe('Changed fields. When type changes, supply the source or category required by the resulting transaction type.'),
    }).strict(),
    outputSchema: receipt,
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  }, input => result(() => store.updateTransaction(input)));

  return server;
}
