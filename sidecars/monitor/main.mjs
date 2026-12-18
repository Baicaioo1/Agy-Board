/**
 * Official Antigravity Sidecar backend for Local Usage Monitor.
 * Supports true zero-downtime hot-reloading of UI, parser, quota, and updater modules.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { SidecarApp, Response } from 'sidecar_sdk';

const __dirname = dirname(fileURLToPath(import.meta.url));
const app = new SidecarApp();

let scanner;
let updater;
let quotaMonitor;
let readInstallMeta;
let readInstalledVersion;

function scheduleHardRestart() {
  const timer = setTimeout(() => {
    process.exit(0);
  }, 260);
  timer.unref?.();
}

async function loadModules() {
  if (quotaMonitor) {
    try { quotaMonitor.stop(); } catch {}
  }
  const bust = `?t=${Date.now()}`;
  const parserMod = await import(pathToFileURL(join(__dirname, 'parser.mjs')).href + bust);
  const updaterMod = await import(pathToFileURL(join(__dirname, 'updater.mjs')).href + bust);

  scanner = parserMod.createUsageScanner();
  readInstallMeta = updaterMod.readInstallMeta;
  readInstalledVersion = updaterMod.readInstalledVersion;
  quotaMonitor = parserMod.createOfficialQuotaMonitor({
    getLocalBucketUsage: (poolId, startMs, endMs) => scanner.getLocalBucketUsage(poolId, startMs, endMs),
  });
  quotaMonitor.start();

  updater = updaterMod.createUpdater({
    onHotReload: loadModules,
    onScheduleRestart: scheduleHardRestart,
  });
}

await loadModules();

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
  const officialQuota = quotaMonitor ? quotaMonitor.getSnapshot() : null;
  const payload = scanner.scan(requestedId, officialQuota);
  const meta = readInstallMeta();
  payload.pluginMeta = {
    version: readInstalledVersion(),
    installedShort: meta.installedCommit.slice(0, 7),
    repo: meta.repo,
  };
  return payload;
}, 'POST');

app.api('/api/quota/refresh', async () => {
  if (!quotaMonitor) return { ok: false, error: 'quota monitor not loaded' };
  const snap = await quotaMonitor.refresh({ force: true });
  return { ok: snap.status === 'ok', quota: snap };
}, 'POST');

app.api('/api/update/check', () => updater.check(), 'POST');
app.api('/api/update/apply', () => updater.apply(), 'POST');
app.api('/healthz', () => ({ ok: true, pid: process.pid }), 'GET');

app.run();
