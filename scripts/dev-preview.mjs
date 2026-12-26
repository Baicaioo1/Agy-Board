#!/usr/bin/env node
/**
 * Standalone local dev preview server for Agy-Board (no Antigravity restart needed).
 * Binds 127.0.0.1 on an ephemeral port (or --port N) and serves real local usage logs.
 * Usage:
 *   node scripts/dev-preview.mjs
 *   node scripts/dev-preview.mjs --smoke
 */
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createOfficialQuotaMonitor, createUsageScanner } from '../sidecars/monitor/parser.mjs';
import { createUpdater, readInstallMeta, readInstalledVersion } from '../sidecars/monitor/updater.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const MONITOR_DIR = join(__dirname, '..', 'sidecars', 'monitor');
const smokeMode = process.argv.includes('--smoke');
const portArgIdx = process.argv.indexOf('--port');
const reqPort = portArgIdx >= 0 ? Number(process.argv[portArgIdx + 1]) || 0 : 0;

process.env.AGY_ALLOW_UNAUTHENTICATED_DEV = '1';

const scanner = createUsageScanner();
const getLocalBucketUsage = (poolId, startMs, endMs, cached) => scanner.getLocalBucketUsage(poolId, startMs, endMs, cached);
getLocalBucketUsage.loadAll = () => scanner.loadAllParsedConversations();
const quotaMonitor = createOfficialQuotaMonitor({
  getLocalBucketUsage,
  getLocalActivitySig: () => scanner.getLocalActivitySig(),
});
const updater = createUpdater();

const staticFiles = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/styles.css', ['styles.css', 'text/css; charset=utf-8']],
  ['/app.js', ['app.js', 'application/javascript; charset=utf-8']],
]);

function readJsonBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch {
        resolve({});
      }
    });
    req.on('error', () => resolve({}));
  });
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', 'http://127.0.0.1');
  if (req.method === 'GET' && url.pathname === '/healthz') {
    return sendJson(res, 200, { ok: true, pid: process.pid, mode: 'dev-preview' });
  }
  if (req.method === 'GET' && staticFiles.has(url.pathname)) {
    const [file, contentType] = staticFiles.get(url.pathname);
    try {
      res.writeHead(200, { 'Content-Type': contentType, 'Cache-Control': 'no-store' });
      res.end(readFileSync(join(MONITOR_DIR, file), 'utf8'));
    } catch {
      res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Service Unavailable');
    }
    return;
  }
  if (req.method === 'POST' && url.pathname === '/api/usage') {
    const data = await readJsonBody(req);
    const payload = scanner.scan(data?.conversationId || '', quotaMonitor.getSnapshot());
    const meta = readInstallMeta();
    payload.serverPid = process.pid;
    payload.pluginMeta = { version: readInstalledVersion(), installedShort: meta.installedCommit.slice(0, 7), repo: meta.repo };
    return sendJson(res, 200, payload);
  }
  if (req.method === 'POST' && url.pathname === '/api/update/check') {
    return sendJson(res, 200, await updater.check());
  }
  if (req.method === 'POST' && url.pathname === '/api/quota/refresh') {
    const snap = await quotaMonitor.refresh({ force: true });
    return sendJson(res, 200, { ok: snap.status === 'ok', quota: snap });
  }
  res.writeHead(404);
  res.end('Not found');
});

await new Promise((resolve) => server.listen(reqPort, '127.0.0.1', resolve));
const { port } = server.address();
const baseUrl = `http://127.0.0.1:${port}`;
console.log(`[dev-preview] listening at ${baseUrl}`);

const closeAll = () => {
  quotaMonitor.stop();
  server.closeAllConnections?.();
  server.close(() => process.exit(0));
};
process.on('SIGINT', closeAll);
process.on('SIGTERM', closeAll);

if (smokeMode) {
  try {
    const hz = await fetch(`${baseUrl}/healthz`).then((r) => r.json());
    const html = await fetch(`${baseUrl}/`);
    const bad = await fetch(`${baseUrl}/%2e%2e/plugin.json`);
    if (!hz.ok || html.status !== 200 || bad.status !== 404) {
      throw new Error(`smoke failed: hz=${JSON.stringify(hz)} html=${html.status} bad=${bad.status}`);
    }
    console.log(`[dev-preview] smoke OK (${baseUrl})`);
    closeAll();
  } catch (err) {
    console.error('[dev-preview] smoke error:', err?.message || err);
    quotaMonitor.stop();
    server.closeAllConnections?.();
    server.close(() => process.exit(1));
  }
}
