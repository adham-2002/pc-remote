import test from 'node:test';
import assert from 'node:assert/strict';
import { instructionsText, mcpSettings } from '../src/core/instructions.js';

const details = { url: 'https://pc.example.ts.net', key: 'KEY123' };

test('instructions contain the URL, key, header, follow-up tools and the delete rule', () => {
  const text = instructionsText(details);
  for (const part of [
    'https://pc.example.ts.net/api/help', 'Authorization: Bearer KEY123', 'job_status',
    'confirmation_status', 'send_file', 'screenshot',
    'confirm_deletion', 'mouse_click', 'type_text',
  ]) assert.ok(text.includes(part), part);
  assert.match(text, /do not retry a waiting deletion/i);
  assert.match(text, /never confirm on your own/i);
  assert.match(instructionsText({ ...details, chatConfirm: false }), /only on the PC/i);
});

test('MCP settings point at /mcp with the key in the header, not the address', () => {
  const server = JSON.parse(mcpSettings(details)).mcpServers['pc-remote'];
  assert.equal(server.url, 'https://pc.example.ts.net/mcp');
  assert.deepEqual(server.headers, { Authorization: 'Bearer KEY123' });
});
