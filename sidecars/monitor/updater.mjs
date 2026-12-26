/**
 * Cross-platform hot-updater for local-usage-monitor (macOS / Windows / Linux).
 * Supports private & public GitHub repositories via:
 *   1. Local git clone fast-forward (when installed from a git clone)
 *   2. GitHub CLI (`gh api`) authenticated fetch (works on private repos without local clone)
 *   3. `git clone --depth 1` via OS credential manager (Keychain / Windows GCM)
 * Strictly writes only the allowlisted plugin files and preserves the machine's Node path.
 */
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
export const PLUGIN_DIR = resolve(__dirname, '..', '..');
export const META_PATH = join(PLUGIN_DIR, 'install_meta.json');
export const DEFAULT_REPO = 'Baicaioo1/Agy-Board';
const LEGACY_REPOS = new Set(['baicaioo1/local-usage-monitor', 'baicaioo1/agy-borad']);
export const DEFAULT_BRANCH = 'main';

const SHA_RE = /^[0-9a-f]{40}$/i;
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const BRANCH_RE = /^[A-Za-z0-9._/-]{1,64}$/;

export function isHostElectronExe(cmd) {
  const s = String(cmd || '').trim();
  if (!s) return false;
  return /(?:^|[\\/])(?:antigravity|electron)(?:\.exe)?$/i.test(s);
}

export const UPDATABLE_FILES = [
  'plugin.json',
  'README.md',
  'install.mjs',
  'assets/logo.svg',
  'sidecars/monitor/package.json',
  'sidecars/monitor/parser.mjs',
  'sidecars/monitor/updater.mjs',
  'sidecars/monitor/index.html',
  'sidecars/monitor/styles.css',
  'sidecars/monitor/app.js',
  'sidecars/monitor/main.mjs',
  'sidecars/monitor/sidecar.json',
];

const HARD_RESTART_FILES = new Set([
  'sidecars/monitor/main.mjs',
  'sidecars/monitor/package.json',
  'sidecars/monitor/sidecar.json',
]);

const HOT_MODULE_FILES = new Set([
  'sidecars/monitor/parser.mjs',
  'sidecars/monitor/updater.mjs',
]);

function execFileAsync(cmd, args, { cwd, timeoutMs = 15000 } = {}) {
  return new Promise((resolvePromise) => {
    try {
      execFile(cmd, args, {
        cwd,
        encoding: 'utf8',
        timeout: timeoutMs,
        maxBuffer: 10 * 1024 * 1024,
        windowsHide: true,
      }, (err, stdout, stderr) => {
        resolvePromise({
          ok: !err,
          stdout: String(stdout || ''),
          stderr: String(stderr || ''),
          error: err ? err.message : '',
        });
      });
    } catch (syncErr) {
      resolvePromise({
        ok: false,
        stdout: '',
        stderr: '',
        error: syncErr?.message || String(syncErr),
      });
    }
  });
}

function resolveExecutable(name, extraCandidates = []) {
  const candidates = process.platform === 'win32'
    ? [`${name}.exe`, ...extraCandidates]
    : [name, ...extraCandidates];
  for (const c of candidates) {
    if (c.includes('/') || c.includes('\\')) {
      if (existsSync(c)) return c;
    } else {
      return c;
    }
  }
  return name;
}

function ghCandidates() {
  if (process.platform === 'win32') {
    const pf = process.env.ProgramFiles || 'C:\\Program Files';
    const local = process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local');
    return [
      join(pf, 'GitHub CLI', 'gh.exe'),
      join(local, 'Programs', 'GitHub CLI', 'gh.exe'),
      'gh.exe',
    ];
  }
  return [
    join(homedir(), '.local', 'bin', 'gh'),
    '/opt/homebrew/bin/gh',
    '/usr/local/bin/gh',
    '/usr/bin/gh',
    'gh',
  ];
}

function gitCandidates() {
  if (process.platform === 'win32') {
    const pf = process.env.ProgramFiles || 'C:\\Program Files';
    return [
      join(pf, 'Git', 'cmd', 'git.exe'),
      join(pf, 'Git', 'bin', 'git.exe'),
      'git.exe',
    ];
  }
  return ['/usr/bin/git', '/opt/homebrew/bin/git', '/usr/local/bin/git', 'git'];
}

async function runFirstWorking(candidates, args, opts = {}) {
  let last = { ok: false, stdout: '', stderr: '', error: 'executable not found' };
  for (const bin of candidates) {
    if ((bin.includes('/') || bin.includes('\\')) && !existsSync(bin)) continue;
    const res = await execFileAsync(bin, args, opts);
    if (res.ok) return { ...res, bin };
    last = { ...res, bin };
    if (!/ENOENT|not found|cannot find/i.test(res.error || res.stderr)) {
      return last;
    }
  }
  return last;
}

export function readInstallMeta() {
  const defaults = {
    repo: DEFAULT_REPO,
    branch: DEFAULT_BRANCH,
    installedCommit: '',
    repoRoot: '',
    installedAtMs: 0,
  };
  if (!existsSync(META_PATH)) return defaults;
  try {
    const parsed = JSON.parse(readFileSync(META_PATH, 'utf8'));
    if (!parsed || typeof parsed !== 'object') return defaults;
    const rawRepo = typeof parsed.repo === 'string' && REPO_RE.test(parsed.repo.trim())
      ? parsed.repo.trim()
      : DEFAULT_REPO;
    const repo = LEGACY_REPOS.has(rawRepo.toLowerCase()) ? DEFAULT_REPO : rawRepo;
    const branch = typeof parsed.branch === 'string' && BRANCH_RE.test(parsed.branch.trim())
      ? parsed.branch.trim()
      : DEFAULT_BRANCH;
    const installedCommit = typeof parsed.installedCommit === 'string' && SHA_RE.test(parsed.installedCommit.trim())
      ? parsed.installedCommit.trim().toLowerCase()
      : '';
    const repoRoot = typeof parsed.repoRoot === 'string' ? parsed.repoRoot.trim() : '';
    const installedAtMs = Number.isFinite(Number(parsed.installedAtMs)) ? Number(parsed.installedAtMs) : 0;
    return { repo, branch, installedCommit, repoRoot, installedAtMs };
  } catch {
    return defaults;
  }
}

export function readInstalledVersion() {
  try {
    const pkg = JSON.parse(readFileSync(join(PLUGIN_DIR, 'plugin.json'), 'utf8'));
    return typeof pkg.version === 'string' ? pkg.version : '1.0.0';
  } catch {
    return '1.0.0';
  }
}

function writeFileAtomic(destPath, contentBuf) {
  mkdirSync(dirname(destPath), { recursive: true });
  const tmpPath = `${destPath}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(tmpPath, contentBuf);
  try {
    renameSync(tmpPath, destPath);
  } catch {
    // Windows AV/handle fallback when atomic rename hits EPERM/EBUSY
    try {
      writeFileSync(destPath, contentBuf);
    } finally {
      try { rmSync(tmpPath, { force: true }); } catch {}
    }
  }
}

export async function checkRemoteHead(meta = readInstallMeta()) {
  const { repo, branch } = meta;

  // 1. GitHub CLI (works for private and public repos)
  const ghRes = await runFirstWorking(
    ghCandidates(),
    ['api', `repos/${repo}/commits/${branch}`, '--jq', '.sha'],
    { timeoutMs: 8000 }
  );
  if (ghRes.ok) {
    const sha = ghRes.stdout.trim().toLowerCase();
    if (SHA_RE.test(sha)) {
      return { ok: true, sha, via: 'gh', repo, branch };
    }
  }

  // 2. Public GitHub REST API (zero auth required for public repos like Agy-Board)
  try {
    const res = await fetch(`https://api.github.com/repos/${repo}/commits/${branch}`, {
      headers: {
        'User-Agent': 'Agy-Board-local-usage-monitor',
        Accept: 'application/vnd.github.v3+json',
      },
      signal: AbortSignal.timeout(8000),
    });
    if (res.ok) {
      const body = await res.json();
      const sha = typeof body?.sha === 'string' ? body.sha.trim().toLowerCase() : '';
      if (SHA_RE.test(sha)) {
        return { ok: true, sha, via: 'https', repo, branch };
      }
    }
  } catch {}

  // 3. git ls-remote (uses macOS Keychain / Windows Git Credential Manager)
  const repoUrl = `https://github.com/${repo}.git`;
  const gitRes = await runFirstWorking(
    gitCandidates(),
    ['ls-remote', repoUrl, `refs/heads/${branch}`],
    { timeoutMs: 10000 }
  );
  if (gitRes.ok) {
    const m = /^([0-9a-f]{40})\b/i.exec(gitRes.stdout.trim());
    if (m) {
      return { ok: true, sha: m[1].toLowerCase(), via: 'git', repo, branch };
    }
  }

  const hint = ghRes.stderr || gitRes.stderr || ghRes.error || gitRes.error || '无法连接 GitHub';
  return {
    ok: false,
    sha: '',
    via: '',
    repo,
    branch,
    error: `检查更新失败（请检查网络连接或 GitHub 访问）：${hint.trim().slice(0, 140)}`,
  };
}

export async function fetchFilesViaLocalRepo(repoRoot, branch, targetSha) {
  if (!repoRoot || !existsSync(join(repoRoot, '.git'))) return null;
  const curBranch = await runFirstWorking(gitCandidates(), ['symbolic-ref', '--short', 'HEAD'], {
    cwd: repoRoot,
    timeoutMs: 5000,
  });
  if (!curBranch.ok || curBranch.stdout.trim() !== branch) return null;

  const dirty = await runFirstWorking(gitCandidates(), ['status', '--porcelain'], {
    cwd: repoRoot,
    timeoutMs: 5000,
  });
  if (!dirty.ok || dirty.stdout.trim().length > 0) return null;

  const pull = await runFirstWorking(gitCandidates(), ['pull', '--ff-only', 'origin', branch], {
    cwd: repoRoot,
    timeoutMs: 20000,
  });
  if (!pull.ok) return null;

  const head = await runFirstWorking(gitCandidates(), ['rev-parse', 'HEAD'], {
    cwd: repoRoot,
    timeoutMs: 5000,
  });
  if (!head.ok || head.stdout.trim().toLowerCase() !== targetSha) return null;

  const files = new Map();
  for (const rel of UPDATABLE_FILES) {
    const full = join(repoRoot, ...rel.split('/'));
    if (!existsSync(full)) return null;
    files.set(rel, readFileSync(full));
  }
  return { files, via: 'local-git' };
}

async function fetchFilesViaGh(repo, targetSha) {
  const files = new Map();
  for (const rel of UPDATABLE_FILES) {
    const res = await runFirstWorking(
      ghCandidates(),
      ['api', `repos/${repo}/contents/${rel}?ref=${targetSha}`, '--jq', '.content'],
      { timeoutMs: 12000 }
    );
    if (!res.ok) return null;
    const b64 = res.stdout.replace(/\s+/g, '');
    if (!b64) return null;
    files.set(rel, Buffer.from(b64, 'base64'));
  }
  return { files, via: 'gh-api' };
}

async function fetchFilesViaRawHttps(repo, targetSha) {
  const files = new Map();
  try {
    const results = await Promise.all(UPDATABLE_FILES.map(async (rel) => {
      const url = `https://raw.githubusercontent.com/${repo}/${targetSha}/${rel}`;
      const res = await fetch(url, {
        headers: { 'User-Agent': 'Agy-Board-local-usage-monitor' },
        signal: AbortSignal.timeout(10000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${rel}`);
      const buf = Buffer.from(await res.arrayBuffer());
      return [rel, buf];
    }));
    for (const [rel, buf] of results) files.set(rel, buf);
    return { files, via: 'raw-https' };
  } catch {
    return null;
  }
}

async function fetchFilesViaTempClone(repo, branch, targetSha) {
  const tmpDir = mkdtempSync(join(tmpdir(), 'lum-update-'));
  try {
    const clone = await runFirstWorking(
      gitCandidates(),
      ['clone', '--depth', '1', '--branch', branch, `https://github.com/${repo}.git`, tmpDir],
      { timeoutMs: 25000 }
    );
    if (!clone.ok) return null;

    const head = await runFirstWorking(gitCandidates(), ['rev-parse', 'HEAD'], {
      cwd: tmpDir,
      timeoutMs: 5000,
    });
    if (!head.ok || head.stdout.trim().toLowerCase() !== targetSha) return null;

    const files = new Map();
    for (const rel of UPDATABLE_FILES) {
      const full = join(tmpDir, ...rel.split('/'));
      if (!existsSync(full)) return null;
      files.set(rel, readFileSync(full));
    }
    return { files, via: 'git-clone' };
  } finally {
    try {
      rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  }
}

export function applyFilesWithRollback(pendingWrites, writeFn = writeFileAtomic) {
  const applied = [];
  try {
    for (const item of pendingWrites) {
      writeFn(item.dest, item.nextBuf);
      applied.push(item);
    }
    return { ok: true, applied };
  } catch (writeErr) {
    for (let i = applied.length - 1; i >= 0; i -= 1) {
      const item = applied[i];
      try {
        if (item.prevBuf === null) rmSync(item.dest, { force: true });
        else writeFileAtomic(item.dest, item.prevBuf);
      } catch {}
    }
    return { ok: false, applied, error: writeErr };
  }
}

export function createUpdater({ onHotReload, onScheduleRestart } = {}) {
  let inFlight = null;

  async function check() {
    const meta = readInstallMeta();
    const version = readInstalledVersion();
    const remote = await checkRemoteHead(meta);
    if (!remote.ok) {
      return {
        ok: false,
        version,
        repo: meta.repo,
        branch: meta.branch,
        installedCommit: meta.installedCommit,
        installedShort: meta.installedCommit.slice(0, 7),
        remoteCommit: '',
        remoteShort: '',
        updateAvailable: false,
        error: remote.error,
      };
    }

    const updateAvailable = !meta.installedCommit || meta.installedCommit !== remote.sha;
    return {
      ok: true,
      version,
      repo: meta.repo,
      branch: meta.branch,
      via: remote.via,
      installedCommit: meta.installedCommit,
      installedShort: meta.installedCommit.slice(0, 7),
      remoteCommit: remote.sha,
      remoteShort: remote.sha.slice(0, 7),
      updateAvailable,
    };
  }

  async function apply() {
    if (inFlight) return inFlight;
    inFlight = (async () => {
      const meta = readInstallMeta();
      const status = await check();
      if (!status.ok) return { ...status, updated: false };
      if (!status.updateAvailable) {
        return {
          ...status,
          ok: true,
          updated: false,
          upToDate: true,
          needsRestart: false,
          message: `已是最新版本 (${status.remoteShort})`,
        };
      }

      const targetSha = status.remoteCommit;
      const fetched =
        (await fetchFilesViaLocalRepo(meta.repoRoot, meta.branch, targetSha)) ||
        (await fetchFilesViaRawHttps(meta.repo, targetSha)) ||
        (await fetchFilesViaGh(meta.repo, targetSha)) ||
        (await fetchFilesViaTempClone(meta.repo, meta.branch, targetSha));

      if (!fetched) {
        return {
          ...status,
          ok: false,
          updated: false,
          error: '拉取更新文件失败，请检查网络连接或稍后重试。',
        };
      }

      // Validate manifests and critical files before touching disk
      let parsedPlugin;
      let parsedSidecar;
      try {
        parsedPlugin = JSON.parse(fetched.files.get('plugin.json').toString('utf8'));
        parsedSidecar = JSON.parse(fetched.files.get('sidecars/monitor/sidecar.json').toString('utf8'));
        if (parsedPlugin?.name !== 'local-usage-monitor' || !parsedSidecar?.args) {
          throw new Error('插件清单校验未通过');
        }
      } catch (err) {
        return {
          ...status,
          ok: false,
          updated: false,
          error: `远端清单无效，已取消更新：${err.message}`,
        };
      }

      for (const reqFile of ['sidecars/monitor/main.mjs', 'sidecars/monitor/parser.mjs', 'sidecars/monitor/index.html', 'sidecars/monitor/app.js']) {
        const buf = fetched.files.get(reqFile);
        if (!buf || buf.length < 200) {
          return {
            ...status,
            ok: false,
            updated: false,
            error: `下载文件异常截断 (${reqFile})，已取消更新`,
          };
        }
      }

      // Syntax-check staged JS/MJS files before overwriting any live sidecar file.
      const syntaxFiles = [
        'install.mjs',
        'sidecars/monitor/main.mjs',
        'sidecars/monitor/parser.mjs',
        'sidecars/monitor/updater.mjs',
        'sidecars/monitor/app.js',
      ];
      const stageDir = mkdtempSync(join(tmpdir(), 'lum-syntax-'));
      try {
        for (const rel of syntaxFiles) {
          const buf = fetched.files.get(rel);
          if (!buf) continue;
          const tmpFile = join(stageDir, ...rel.split('/'));
          mkdirSync(dirname(tmpFile), { recursive: true });
          writeFileSync(tmpFile, buf);
          const checkRes = await new Promise((resolvePromise) => {
            execFile(process.execPath, ['--check', tmpFile], {
              env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
              encoding: 'utf8',
              timeout: 5000,
              windowsHide: true,
            }, (err, _stdout, stderr) => {
              resolvePromise({ ok: !err, err: (stderr || err?.message || '').trim() });
            });
          });
          if (!checkRes.ok) {
            return {
              ...status,
              ok: false,
              updated: false,
              error: `远端脚本语法校验失败 (${rel})，已取消更新：${checkRes.err.slice(0, 120)}`,
            };
          }
        }
      } finally {
        try { rmSync(stageDir, { recursive: true, force: true }); } catch {}
      }

      // Preserve working Node.js command; never write Antigravity/Electron GUI binary
      // (without ELECTRON_RUN_AS_NODE=1 injected by the host it launches GUI & exits immediately).
      let existingCmd = '';
      const localSidecarPath = join(PLUGIN_DIR, 'sidecars', 'monitor', 'sidecar.json');
      if (existsSync(localSidecarPath)) {
        try {
          const cur = JSON.parse(readFileSync(localSidecarPath, 'utf8'));
          const candidate = typeof cur?.command === 'string' ? cur.command.trim() : '';
          if (candidate && !isHostElectronExe(candidate)) {
            existingCmd = candidate;
          }
        } catch {}
      }
      const runningInHostElectron = Boolean(process.versions?.electron) || isHostElectronExe(process.execPath);
      if (runningInHostElectron || process.platform === 'win32') {
        parsedSidecar.command = existingCmd || 'node';
      } else {
        parsedSidecar.command = existingCmd || process.execPath || 'node';
      }
      fetched.files.set('sidecars/monitor/sidecar.json', Buffer.from(JSON.stringify(parsedSidecar, null, 2) + '\n', 'utf8'));

      // Detect whether hot module reload or full process restart is required,
      // snapshotting previous contents so partial failures roll back cleanly.
      let needsHardRestart = false;
      let needsHotReload = false;
      const pendingWrites = [];
      for (const rel of UPDATABLE_FILES) {
        const dest = join(PLUGIN_DIR, ...rel.split('/'));
        const nextBuf = fetched.files.get(rel);
        let changed = true;
        let prevBuf = null;
        if (existsSync(dest)) {
          try {
            prevBuf = readFileSync(dest);
            if (rel === 'sidecars/monitor/sidecar.json') {
              const oldParsed = JSON.parse(prevBuf.toString('utf8'));
              changed = JSON.stringify(oldParsed) !== JSON.stringify(parsedSidecar);
            } else {
              changed = !prevBuf.equals(nextBuf);
            }
          } catch {}
        }
        if (changed) {
          pendingWrites.push({ rel, dest, nextBuf, prevBuf });
        }
      }

      const rollbackRes = applyFilesWithRollback(pendingWrites, writeFileAtomic);
      if (!rollbackRes.ok) {
        return {
          ...status,
          ok: false,
          updated: false,
          error: `写入更新文件失败，已回滚全部更改：${rollbackRes.error?.message || String(rollbackRes.error)}`,
        };
      }
      for (const item of rollbackRes.applied) {
        if (HARD_RESTART_FILES.has(item.rel)) needsHardRestart = true;
        else if (HOT_MODULE_FILES.has(item.rel)) needsHotReload = true;
      }

      const nextMeta = {
        repo: meta.repo,
        branch: meta.branch,
        installedCommit: targetSha,
        repoRoot: meta.repoRoot,
        installedAtMs: Date.now(),
      };
      writeFileAtomic(META_PATH, Buffer.from(JSON.stringify(nextMeta, null, 2) + '\n', 'utf8'));

      if (needsHardRestart && typeof onScheduleRestart === 'function') {
        onScheduleRestart();
      } else if (needsHotReload && typeof onHotReload === 'function') {
        await onHotReload();
      }

      return {
        ok: true,
        updated: true,
        upToDate: true,
        via: fetched.via,
        hotReloaded: needsHotReload && !needsHardRestart,
        needsRestart: needsHardRestart,
        version: parsedPlugin.version || status.version,
        fromCommit: meta.installedCommit,
        fromShort: meta.installedCommit.slice(0, 7),
        installedCommit: targetSha,
        installedShort: targetSha.slice(0, 7),
        remoteCommit: targetSha,
        remoteShort: targetSha.slice(0, 7),
        message: needsHardRestart
          ? `已更新至 ${targetSha.slice(0, 7)}（v${parsedPlugin.version || status.version}），正在重载服务…`
          : `已热更新至 ${targetSha.slice(0, 7)}（v${parsedPlugin.version || status.version}），正在刷新界面…`,
      };
    })();

    try {
      return await inFlight;
    } finally {
      inFlight = null;
    }
  }

  return { check, apply };
}
