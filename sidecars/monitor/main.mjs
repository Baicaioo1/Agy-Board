/**
 * Official Antigravity Sidecar backend for Local Usage Monitor.
 * Supports true zero-downtime hot-reloading of UI, parser, quota, and updater modules.
 * Hardened so background CLI / filesystem errors can never crash startup before readiness.
 */
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

let readyStarted = false;
let shuttingDown = false;
let httpServer = null;

// Never let a background async error terminate the sidecar after readiness,
// but fail fast on startup crashes or port conflicts so the host restarts cleanly.
process.on('unhandledRejection', (err) => {
  console.error('[sidecar] unhandledRejection:', err?.stack || err);
});
process.on('uncaughtException', (err) => {
  console.error('[sidecar] uncaughtException:', err?.stack || err);
  if (!readyStarted || err?.code === 'EADDRINUSE') {
    process.exit(1);
  }
});

async function loadSidecarSdk() {
  try {
    return await import('sidecar_sdk');
  } catch (bareErr) {
    const home = homedir();
    const candidates = [];
    const envAppDir = typeof process.env.ANTIGRAVITY_APP_DATA_DIR === 'string'
      ? process.env.ANTIGRAVITY_APP_DATA_DIR.trim()
      : '';
    if (envAppDir) candidates.push(join(envAppDir, 'lib', 'node_modules', 'sidecar_sdk', 'index.mjs'));
    candidates.push(
      join(home, '.gemini', 'antigravity', 'lib', 'node_modules', 'sidecar_sdk', 'index.mjs'),
      join(home, '.gemini', 'config', 'node_modules', 'sidecar_sdk', 'index.mjs'),
      join(home, '.gemini', 'antigravity-ide', 'lib', 'node_modules', 'sidecar_sdk', 'index.mjs'),
    );
    if (typeof process.env.NODE_PATH === 'string' && process.env.NODE_PATH.trim()) {
      for (const dir of process.env.NODE_PATH.split(delimiter)) {
        if (dir.trim()) candidates.push(join(dir.trim(), 'sidecar_sdk', 'index.mjs'));
      }
    }
    for (const p of candidates) {
      if (existsSync(p)) {
        return await import(pathToFileURL(p).href);
      }
    }
    throw new Error(`Failed to resolve sidecar_sdk (${bareErr?.message || bareErr}). Checked: ${candidates.join(', ')}`);
  }
}

const { SidecarApp, Response } = await loadSidecarSdk();

const __dirname = dirname(fileURLToPath(import.meta.url));
const app = new SidecarApp();

let scanner = null;
let updater = null;
let quotaMonitor = null;
let readInstallMeta = () => ({ repo: '', branch: 'main', installedCommit: '' });
let readInstalledVersion = () => '2.1.4';

function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  const forceExit = setTimeout(() => process.exit(code), 1500);
  forceExit.unref?.();
  try { quotaMonitor?.stop(); } catch {}
  try { httpServer?.closeAllConnections?.(); } catch {}
  Promise.resolve()
    .then(() => app.close())
    .catch(() => {})
    .finally(() => {
      clearTimeout(forceExit);
      process.exit(code);
    });
}

process.on('SIGTERM', () => shutdown(0));
process.on('SIGINT', () => shutdown(0));

function scheduleHardRestart() {
  const timer = setTimeout(() => shutdown(0), 320);
  timer.unref?.();
}

function requireWriteAllowed() {
  if (process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN) return null;
  if (process.env.AGY_ALLOW_UNAUTHENTICATED_DEV === '1') return null;
  return { ok: false, error: '缺少侧边栏认证令牌，已拒绝敏感写操作' };
}

function startQuotaDeferred() {
  if (!quotaMonitor) return;
  const t = setTimeout(() => {
    try {
      quotaMonitor?.start();
    } catch (err) {
      console.error('[sidecar] quota monitor start error:', err?.message || err);
    }
  }, 250);
  t.unref?.();
}

async function loadModules({ startQuotaNow = false } = {}) {
  if (quotaMonitor) {
    try { quotaMonitor.stop(); } catch {}
    quotaMonitor = null;
  }
  const bust = `?t=${Date.now()}`;
  const parserMod = await import(pathToFileURL(join(__dirname, 'parser.mjs')).href + bust);
  const updaterMod = await import(pathToFileURL(join(__dirname, 'updater.mjs')).href + bust);

  scanner = parserMod.createUsageScanner();
  readInstallMeta = updaterMod.readInstallMeta;
  readInstalledVersion = updaterMod.readInstalledVersion;

  if (process.env.AGY_DEMO_QUOTA_JSON) {
    try {
      const demoSnap = JSON.parse(process.env.AGY_DEMO_QUOTA_JSON);
      quotaMonitor = {
        start() {},
        stop() {},
        async refresh() { return demoSnap; },
        getSnapshot() { return demoSnap; },
        async getAuthStatus() {
          return {
            ok: demoSnap.status === 'ok',
            status: demoSnap.status || 'unavailable',
            cliInstalled: demoSnap.cliInstalled ?? null,
            authState: demoSnap.authState || 'unknown',
            platform: demoSnap.platform || process.platform,
            commands: {
              platform: demoSnap.platform || process.platform,
              installCmd: (demoSnap.platform || process.platform) === 'win32'
                ? 'irm https://antigravity.google/cli/install.ps1 | iex'
                : 'curl -fsSL https://antigravity.google/cli/install.sh | bash',
              loginCmd: 'agy login',
              installAndLoginCmd: (demoSnap.platform || process.platform) === 'win32'
                ? 'irm https://antigravity.google/cli/install.ps1 | iex; $env:Path = "$env:LOCALAPPDATA\\agy\\bin;$env:USERPROFILE\\.local\\bin;$env:Path"; agy login'
                : 'curl -fsSL https://antigravity.google/cli/install.sh | bash && export PATH="$HOME/.local/bin:$PATH" && agy login',
            },
            loginFlow: { active: false, mode: '', startedAtMs: 0, message: '', authUrl: '', error: '' },
            error: demoSnap.error || '',
          };
        },
        async startLogin() {
          return {
            ok: false,
            error: '演示模式下不执行真实登录，请复制下方命令在终端运行。',
          };
        },
        async openTerminalHelper() {
          return {
            ok: false,
            manualOnly: true,
            error: '演示模式下不启动系统终端。',
          };
        },
        noteUiActivity() {},
      };
    } catch (err) {
      console.error('[sidecar] invalid AGY_DEMO_QUOTA_JSON:', err?.message || err);
    }
  } else if (typeof parserMod.createOfficialQuotaMonitor === 'function') {
    const getLocalBucketUsage = (poolId, startMs, endMs, cached) => scanner.getLocalBucketUsage(poolId, startMs, endMs, cached);
    getLocalBucketUsage.loadAll = () => scanner.loadAllParsedConversations();
    quotaMonitor = parserMod.createOfficialQuotaMonitor({
      getLocalBucketUsage,
      getLocalActivitySig: () => scanner.getLocalActivitySig(),
    });
    if (startQuotaNow || readyStarted) {
      startQuotaDeferred();
    }
  }

  updater = updaterMod.createUpdater({
    onHotReload: () => loadModules({ startQuotaNow: true }),
    onScheduleRestart: scheduleHardRestart,
  });
}

const NO_CACHE = { 'Cache-Control': 'no-store' };

function serveStatic(filename, contentType) {
  const fullPath = join(__dirname, filename);
  return () => {
    try {
      return new Response(readFileSync(fullPath, 'utf8'), {
        contentType,
        headers: NO_CACHE,
      });
    } catch {
      return new Response('Service Unavailable', {
        status: 503,
        contentType: 'text/plain; charset=utf-8',
        headers: NO_CACHE,
      });
    }
  };
}

app.page('/', serveStatic('index.html', 'text/html; charset=utf-8'));
app.page('/styles.css', serveStatic('styles.css', 'text/css; charset=utf-8'));
app.page('/app.js', serveStatic('app.js', 'application/javascript; charset=utf-8'));

app.api('/api/usage', (data) => {
  if (!scanner) return { error: 'scanner initializing', serverPid: process.pid };
  quotaMonitor?.noteUiActivity?.();
  const requestedId = typeof data?.conversationId === 'string' && data.conversationId.trim()
    ? data.conversationId.trim()
    : (app.config.conversationId || '');
  const officialQuota = quotaMonitor ? quotaMonitor.getSnapshot() : null;
  const payload = scanner.scan(requestedId, officialQuota);
  const meta = readInstallMeta();
  payload.serverPid = process.pid;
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

app.api('/api/quota/auth-status', async () => (
  quotaMonitor?.getAuthStatus ? quotaMonitor.getAuthStatus() : { ok: false, error: 'quota monitor not loaded' }
), 'POST');

app.api('/api/quota/login', async () => {
  const denied = requireWriteAllowed();
  if (denied) return denied;
  return quotaMonitor?.startLogin ? quotaMonitor.startLogin() : { ok: false, error: 'quota monitor not loaded' };
}, 'POST');

app.api('/api/quota/open-terminal', async (data) => {
  const denied = requireWriteAllowed();
  if (denied) return denied;
  return quotaMonitor?.openTerminalHelper ? quotaMonitor.openTerminalHelper(data?.action) : { ok: false, error: 'quota monitor not loaded' };
}, 'POST');

app.api('/api/update/check', () => (updater ? updater.check() : { ok: false, error: 'updater initializing' }), 'POST');
app.api('/api/update/apply', () => {
  const denied = requireWriteAllowed();
  if (denied) return denied;
  return updater ? updater.apply() : { ok: false, error: 'updater initializing' };
}, 'POST');
app.api('/healthz', () => ({ ok: true, pid: process.pid }), 'GET');

try {
  await loadModules({ startQuotaNow: false });
} catch (err) {
  console.error('[sidecar] initial module load warning:', err?.stack || err);
}

httpServer = await app.run();
readyStarted = true;
startQuotaDeferred();
