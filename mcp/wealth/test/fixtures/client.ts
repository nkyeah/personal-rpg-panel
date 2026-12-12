import assert from 'node:assert/strict';
import type { ChildProcess } from 'node:child_process';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { packageRoot } from './vault.js';

class CapturedStdioTransport extends StdioClientTransport {
  readonly stdoutChunks: Buffer[] = [];
  override async start() {
    const started = super.start();
    // The pinned SDK keeps its spawned process here; observe bytes without replacing its protocol parser.
    const child = Reflect.get(this, '_process') as ChildProcess | undefined;
    assert(child?.stdout, 'Pinned SDK child stdout must be available for protocol cleanliness checks.');
    child.stdout.on('data', chunk => this.stdoutChunks.push(Buffer.from(chunk)));
    await started;
  }
}

export async function connectMcp(vaultPath: string, extraArgs: string[] = []) {
  const transport = new CapturedStdioTransport({
    command: process.execPath,
    args: [join(packageRoot, 'dist/index.js'), '--vault', vaultPath, ...extraArgs],
    cwd: packageRoot, stderr: 'pipe',
  });
  let stderr = '';
  transport.stderr?.on('data', chunk => { stderr += String(chunk); });
  const client = new Client({ name: 'wealth-mcp-regression', version: '1.0.0' }, { capabilities: {} });
  const protocolErrors: string[] = [];
  client.onerror = error => protocolErrors.push(error.message);
  try { await client.connect(transport, { timeout: 20_000 }); }
  catch (error) { await transport.close(); throw new Error(`MCP initialization failed: ${String(error)}; stderr: ${stderr}`); }
  return {
    client, transport,
    get stderr() { return stderr; },
    async call<T>(name: string, args: Record<string, unknown> = {}): Promise<T> {
      const result = await client.callTool({ name, arguments: args }, undefined, { timeout: 60_000 });
      assert.notEqual(result.isError, true, JSON.stringify(result));
      assert(result.structuredContent, `${name} must expose structuredContent`);
      const contents = result.content;
      assert(Array.isArray(contents));
      const text = contents.find((item: unknown): item is { type: 'text'; text: string } => {
        if (!item || typeof item !== 'object') return false;
        const block = item as Record<string, unknown>;
        return block.type === 'text' && typeof block.text === 'string';
      });
      assert(text);
      assert.deepEqual(JSON.parse(text.text), result.structuredContent, 'Text JSON and structuredContent must agree.');
      return result.structuredContent as unknown as T;
    },
    async close() {
      await client.close();
      assert.deepEqual(protocolErrors, [], `Protocol errors: ${protocolErrors.join('; ')}`);
      const stdout = Buffer.concat(transport.stdoutChunks).toString('utf8');
      const lines = stdout.split(/\r?\n/).filter(Boolean);
      assert(lines.length > 0, 'Capture must include actual server stdout.');
      for (const line of lines) {
        const message = JSON.parse(line) as Record<string, unknown>;
        assert.equal(message.jsonrpc, '2.0', 'Server stdout must contain JSON-RPC frames only, without diagnostic logging.');
        assert('result' in message || 'error' in message || 'method' in message);
      }
    },
  };
}
