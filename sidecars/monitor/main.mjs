/**
 * Official Antigravity Sidecar backend for Local Usage Monitor.
 * Uses only `sidecar_sdk` and local read-only transcript parsing.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SidecarApp, Response } from 'sidecar_sdk';
import { createUsageScanner } from './parser.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const scanner = createUsageScanner();
const app = new SidecarApp();

const NO_CACHE = { 'Cache-Control': 'no-store' };

function serveStatic(filename, contentType) {
  const fullPath = join(__dirname, filename);
  return () => new Response(readFileSync(fullPath, 'utf8'), {
    contentType,
    headers: NO_CACHE,
  });
}

app.page('/', serveStatic('index.html', 'text/html; charset=utf-8'));
app.page('/styles.css', serveStatic('styles.css', 'text/css; charset=utf-8'));
app.page('/app.js', serveStatic('app.js', 'application/javascript; charset=utf-8'));

app.api('/api/usage', (data) => {
  const requestedId = typeof data?.conversationId === 'string' && data.conversationId.trim()
    ? data.conversationId.trim()
    : (app.config.conversationId || '');
  return scanner.scan(requestedId);
}, 'POST');

app.api('/healthz', () => ({ ok: true }), 'GET');

app.run();
