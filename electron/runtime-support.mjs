import fs from 'node:fs';
import path from 'node:path';

/**
 * Coordinates renderer recovery without coupling the policy to Electron.
 * Repeated notifications received before the scheduled reload are coalesced,
 * and the failure budget is restored only after the renderer remains stable.
 */
export function createRendererRecoveryController({
  reload,
  isDestroyed = () => false,
  maxAttempts = 3,
  recoveryDelayMs = 250,
  stableAfterMs = 10_000,
  setTimer = (callback, delay) => setTimeout(callback, delay),
  clearTimer = (timer) => clearTimeout(timer),
  onRecovery = () => {},
  onExhausted = () => {},
  onReloadError = () => {},
} = {}) {
  if (typeof reload !== 'function') throw new TypeError('reload must be a function');
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1) throw new TypeError('maxAttempts must be a positive integer');

  let attempts = 0;
  let pendingRecovery = null;
  let stableTimer = null;
  let disposed = false;
  let exhaustionReported = false;

  const cancelStableReset = () => {
    if (stableTimer === null) return;
    clearTimer(stableTimer);
    stableTimer = null;
  };

  const rendererGone = (details = {}) => {
    if (disposed || isDestroyed()) return { action: 'ignored', attempts };
    cancelStableReset();

    if (pendingRecovery !== null) return { action: 'coalesced', attempts };
    if (attempts >= maxAttempts) {
      if (!exhaustionReported) {
        exhaustionReported = true;
        onExhausted(details, attempts);
      }
      return { action: 'exhausted', attempts };
    }

    attempts += 1;
    onRecovery(details, attempts);
    pendingRecovery = setTimer(() => {
      pendingRecovery = null;
      if (disposed || isDestroyed()) return;
      try {
        reload();
      } catch (error) {
        onReloadError(error);
      }
    }, Math.max(0, recoveryDelayMs));
    return { action: 'scheduled', attempts };
  };

  const rendererLoaded = () => {
    if (disposed || isDestroyed()) return;
    cancelStableReset();
    stableTimer = setTimer(() => {
      stableTimer = null;
      attempts = 0;
      exhaustionReported = false;
    }, Math.max(0, stableAfterMs));
  };

  const dispose = () => {
    disposed = true;
    cancelStableReset();
    if (pendingRecovery !== null) {
      clearTimer(pendingRecovery);
      pendingRecovery = null;
    }
  };

  return {
    rendererGone,
    rendererLoaded,
    dispose,
    getState: () => ({
      attempts,
      recoveryPending: pendingRecovery !== null,
      stableResetPending: stableTimer !== null,
      disposed,
    }),
  };
}

const SECRET_PATTERNS = [
  [/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]'],
  [/\bAIza[A-Za-z0-9_-]{20,}\b/g, '[REDACTED_FIREBASE_KEY]'],
  [/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '[REDACTED_TOKEN]'],
  [/([?&](?:api[_-]?key|token|secret|password|pin|authorization)=)[^&#\s]+/gi, '$1[REDACTED]'],
  [/((?:api[_-]?key|token|secret|password|passwd|pin|authorization)\s*[=:]\s*)[^\s,;}]+/gi, '$1[REDACTED]'],
  [/("(?:api[_-]?key|token|secret|password|passwd|pin|authorization)"\s*:\s*")[^"]*(")/gi, '$1[REDACTED]$2'],
];

export function sanitizeDiagnosticValue(value) {
  let text;
  if (value instanceof Error) {
    text = value.stack || `${value.name}: ${value.message}`;
  } else if (typeof value === 'string') {
    text = value;
  } else {
    try {
      text = JSON.stringify(value);
    } catch {
      text = String(value);
    }
  }

  for (const [pattern, replacement] of SECRET_PATTERNS) {
    text = text.replace(pattern, replacement);
  }
  return text.slice(0, 20_000);
}

function rotateLogs(logFile, maxFiles) {
  for (let index = maxFiles - 1; index >= 1; index -= 1) {
    const source = index === 1 ? logFile : `${logFile}.${index - 1}`;
    const destination = `${logFile}.${index}`;
    if (fs.existsSync(source)) fs.renameSync(source, destination);
  }
}

export function createDiagnosticLogger(logDir, options = {}) {
  const maxBytes = options.maxBytes ?? 1_000_000;
  const maxFiles = options.maxFiles ?? 4;
  fs.mkdirSync(logDir, { recursive: true, mode: 0o700 });
  const logFile = path.join(logDir, 'legwan.log');

  const write = (level, values) => {
    try {
      if (fs.existsSync(logFile) && fs.statSync(logFile).size >= maxBytes) {
        rotateLogs(logFile, maxFiles);
      }
      const message = values.map(sanitizeDiagnosticValue).join(' ');
      fs.appendFileSync(logFile, `${new Date().toISOString()} ${level} ${message}\n`, {
        encoding: 'utf8',
        mode: 0o600,
      });
    } catch {
      // Logging must never stop the application from starting.
    }
  };

  return {
    path: logFile,
    info: (...values) => write('INFO', values),
    warn: (...values) => write('WARN', values),
    error: (...values) => write('ERROR', values),
  };
}

function backupTimestamp(date) {
  return date.toISOString().replace(/[:.]/g, '-');
}

export function saveAutomaticBackup({ backupDir, payload, appVersion, reason = 'scheduled', now = new Date(), force = false }) {
  if (typeof payload !== 'string' || Buffer.byteLength(payload, 'utf8') > 100 * 1024 * 1024) {
    throw new Error('Invalid automatic backup payload');
  }

  const parsed = JSON.parse(payload);
  // Keep in sync with SUPPORTED_BACKUP_VERSIONS in src/lib/backup/types.ts.
  // This was pinned to version 1 while the app emits version 2, so every
  // automatic backup threw "Invalid Legwan backup document" on launch. That
  // also silently blocked update installation, since quitAndInstall is gated
  // on a successful pre-update backup.
  const supportedBackupVersions = [1, 2];
  if (parsed?.format !== 'legwan-backup'
    || !supportedBackupVersions.includes(parsed?.version)
    || !parsed?.checksum
    || !parsed?.data) {
    throw new Error(`Invalid Legwan backup document (format=${parsed?.format}, version=${parsed?.version})`);
  }

  fs.mkdirSync(backupDir, { recursive: true, mode: 0o700 });
  const stateFile = path.join(backupDir, '.automatic-backup-state.json');
  if (!force && fs.existsSync(stateFile)) {
    try {
      const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
      const ageMs = now.getTime() - new Date(state.createdAt).getTime();
      if (Number.isFinite(ageMs) && ageMs >= 0 && ageMs < 24 * 60 * 60 * 1000) {
        return { saved: false, skipped: true, path: state.path ?? null };
      }
    } catch {
      // A corrupt state file should not prevent a fresh backup.
    }
  }

  const safeVersion = String(appVersion).replace(/[^0-9A-Za-z.-]/g, '_').slice(0, 32);
  const safeReason = String(reason).replace(/[^0-9A-Za-z_-]/g, '_').slice(0, 24);
  const filename = `legwan-auto-${backupTimestamp(now)}-v${safeVersion}-${safeReason}.json`;
  const target = path.join(backupDir, filename);
  const temporary = `${target}.tmp`;
  fs.writeFileSync(temporary, payload, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
  fs.renameSync(temporary, target);
  fs.writeFileSync(stateFile, JSON.stringify({ createdAt: now.toISOString(), path: target }), {
    encoding: 'utf8',
    mode: 0o600,
  });

  const backups = fs.readdirSync(backupDir)
    .filter(name => /^legwan-auto-.*\.json$/.test(name))
    .map(name => ({ name, mtimeMs: fs.statSync(path.join(backupDir, name)).mtimeMs }))
    .sort((a, b) => b.mtimeMs - a.mtimeMs);
  for (const oldBackup of backups.slice(14)) {
    fs.rmSync(path.join(backupDir, oldBackup.name), { force: true });
  }

  return { saved: true, skipped: false, path: target };
}

/**
 * Extract the `autoUpdater` singleton from an imported electron-updater module.
 *
 * electron-updater is CommonJS and publishes `autoUpdater` through a lazy
 * `Object.defineProperty(exports, 'autoUpdater', { get })`. cjs-module-lexer
 * cannot see that pattern, so the ESM namespace produced by
 * `await import('electron-updater')` carries every class (NsisUpdater,
 * AppUpdater...) but NOT `autoUpdater` - it exists only on the default export.
 * Destructuring it off the namespace yielded undefined, and 1.7.4 died one line
 * later on `Cannot set properties of undefined (setting 'autoDownload')`.
 *
 * Reading the property constructs a platform updater and needs a live Electron
 * app, so probe with `in` first and only read where the key actually exists.
 */
export function pickAutoUpdater(moduleNamespace) {
  for (const candidate of [moduleNamespace, moduleNamespace?.default]) {
    if (!candidate || typeof candidate !== 'object') continue;
    if (!('autoUpdater' in candidate)) continue;
    const updater = candidate.autoUpdater;
    if (updater) return updater;
  }
  return null;
}

/**
 * Detecting a silent update that never happened.
 *
 * `quitAndInstall(true, …)` hands an installer to Windows and ends the process.
 * Nothing after that line can observe whether the install succeeded, and an NSIS
 * update can stall indefinitely: it extracts a temporary uninstaller to remove
 * the previous version and waits for it on `ExecWait`, which has no timeout
 * (app-builder-lib/templates/nsis/include/installUtil.nsh). Avast sandboxes that
 * uninstaller on every Legwan update - verified across four months of its own
 * autosandbox.log - and on 2026-10-01 it held it at state `Initialized` with
 * zero CPU: created, never run. The update deadlocked forever.
 *
 * While the wizard was still shown this was survivable: the shopkeeper saw a
 * frozen progress bar and could cancel. Installing silently removes that signal
 * entirely - the till closes for an update and simply never comes back, with
 * nothing on screen to explain it. So the app has to notice on its own.
 *
 * The mechanism is a marker written just before quitAndInstall and read on the
 * next launch. Three outcomes, and the version in hand decides which: the marker
 * says what we were trying to become, and `app.getVersion()` says what we are.
 */
const PENDING_UPDATE_FILE = 'pending-update.json';

export function pendingUpdatePath(userDataDir) {
  return path.join(userDataDir, PENDING_UPDATE_FILE);
}

/**
 * What the next launch should conclude from a marker.
 *
 * Pure on purpose: every branch here is reachable in a unit test without an
 * Electron app, an installer or an antivirus.
 */
export function evaluatePendingUpdate({ marker, currentVersion }) {
  // No attempt recorded, or a file we cannot make sense of. Saying nothing is
  // right in both cases - inventing a failure from corrupt JSON would alarm a
  // shopkeeper over a bad disk write.
  if (!marker || typeof marker !== 'object') return { outcome: 'none' };
  const { targetVersion, fromVersion } = marker;
  if (typeof targetVersion !== 'string' || !targetVersion) return { outcome: 'none' };

  if (currentVersion === targetVersion) {
    return { outcome: 'installed', version: targetVersion };
  }

  // Still exactly where we started: the installer ran and changed nothing, which
  // is the deadlock signature.
  if (currentVersion === fromVersion) {
    const attempts = Number.isInteger(marker.attempts) && marker.attempts > 0 ? marker.attempts : 1;
    return { outcome: 'stalled', targetVersion, fromVersion, attempts };
  }

  // Neither version. Someone installed something else by hand in between, so the
  // marker no longer describes reality and has nothing useful to say.
  return { outcome: 'stale' };
}

export function readPendingUpdate(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

export function clearPendingUpdate(filePath) {
  try {
    fs.rmSync(filePath, { force: true });
  } catch {
    // Nothing to do: a marker we cannot delete will simply be re-evaluated, and
    // its verdict is idempotent.
  }
}

/**
 * Record that an installation is about to be attempted.
 *
 * The attempt count carries the advice: a first stall is worth retrying, a
 * repeated one means something on that machine is holding the installer and the
 * merchant needs to be told to act rather than to wait.
 */
export function recordUpdateAttempt({ filePath, targetVersion, currentVersion, now = new Date() }) {
  const previous = readPendingUpdate(filePath);
  const repeat = previous
    && previous.targetVersion === targetVersion
    && previous.fromVersion === currentVersion
    && Number.isInteger(previous.attempts)
    && previous.attempts > 0;

  const marker = {
    targetVersion,
    fromVersion: currentVersion,
    attemptedAt: now.toISOString(),
    attempts: repeat ? previous.attempts + 1 : 1,
  };

  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(marker), { encoding: 'utf8', mode: 0o600 });
  return marker;
}

/**
 * Validate a label print job coming from the renderer.
 *
 * The page size reaches the printer driver, so only plausible label and sheet
 * dimensions are accepted. The document travels as a percent-encoded data: URL,
 * which Chromium refuses beyond 2 MB.
 */
export function normalizeLabelJob(job) {
  const { html, printerName, widthMm, heightMm } = job ?? {};
  if (typeof html !== 'string' || html.length === 0) throw new Error('Invalid label job');
  if (encodeURIComponent(html).length > 2_000_000) throw new Error('Label job too large');
  for (const side of [widthMm, heightMm]) {
    if (!Number.isFinite(side) || side < 15 || side > 300) throw new Error('Invalid label page size');
  }
  return {
    html,
    printerName: typeof printerName === 'string' ? printerName.slice(0, 256) : '',
    page: { width: Math.round(widthMm * 1000), height: Math.round(heightMm * 1000) },
  };
}
