#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { WealthStore } from './store.js';
import { createWealthServer } from './server.js';

interface Options { vault: string; timezone?: string }
const usage = 'Usage: personal-rpg-wealth --vault <vault-directory> [--timezone <IANA-timezone>]';

function argumentsFor(args: string[]): Options | undefined {
  if (args.length === 1 && (args[0] === '--help' || args[0] === '-h')) {
    process.stderr.write(usage + '\n');
    return undefined;
  }
  const values = new Map<string, string>();
  for (let index = 0; index < args.length; index++) {
    const argument = args[index]!;
    const separator = argument.indexOf('=');
    const key = separator < 0 ? argument : argument.slice(0, separator);
    if (key !== '--vault' && key !== '--timezone') throw new Error('Unknown argument ' + key + '. ' + usage);
    if (values.has(key)) throw new Error('Duplicate argument ' + key + '. ' + usage);
    const value = separator < 0 ? args[++index] : argument.slice(separator + 1);
    if (!value?.trim() || value.startsWith('--')) throw new Error('Missing value for ' + key + '. ' + usage);
    values.set(key, value);
  }
  const vault = values.get('--vault');
  if (!vault) throw new Error('A vault directory is required. ' + usage);
  const timezone = values.get('--timezone');
  if (timezone) {
    try { new Intl.DateTimeFormat('en', { timeZone: timezone }).format(new Date()); }
    catch { throw new Error('Use a valid IANA timezone, such as Asia/Shanghai.'); }
  }
  return { vault, ...(timezone ? { timezone } : {}) };
}

async function main(): Promise<void> {
  const options = argumentsFor(process.argv.slice(2));
  if (!options) return;
  if (options.timezone) process.env.TZ = options.timezone;
  const server = createWealthServer(new WealthStore({ vaultPath: options.vault }));
  const transport = new StdioServerTransport();
  let closing = false;
  const close = () => {
    if (closing) return;
    closing = true;
    void server.close().catch(error => {
      process.stderr.write('Wealth MCP shutdown failed: ' + String(error) + '\n');
      process.exitCode = 1;
    });
  };
  process.once('SIGINT', close);
  process.once('SIGTERM', close);
  await server.connect(transport);
}

main().catch(error => {
  process.stderr.write('Wealth MCP could not start: ' + (error instanceof Error ? error.message : String(error)) + '\n');
  process.exitCode = 1;
});
