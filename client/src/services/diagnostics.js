function createClientDiagnostics(deps) {
  const {
    fs,
    path,
    crypto,
    log,
    app,
    machineId,
    baseDir,
    logMaxSizeBytes,
    logRetentionCount,
    getRuntimeContext,
  } = deps;

  let clientLogDir = null;
  let diagnosticsSnapshotPath = null;
  let lastDiagnosticsWriteAt = 0;

  function pruneLogFiles(logDir, baseName, keepCount) {
    try {
      const entries = fs.readdirSync(logDir, { withFileTypes: true })
        .filter((entry) => entry.isFile() && entry.name.startsWith(baseName))
        .map((entry) => {
          const fullPath = path.join(logDir, entry.name);
          const stats = fs.statSync(fullPath);
          return { fullPath, mtimeMs: stats.mtimeMs };
        })
        .sort((left, right) => right.mtimeMs - left.mtimeMs);
      for (const stale of entries.slice(Math.max(keepCount, 1))) {
        fs.rmSync(stale.fullPath, { force: true });
      }
    } catch (_error) {
      // Log pruning is best-effort.
    }
  }

  function resolveWritableLogDir() {
    const preferredDir = process.env.AD_LOG_DIR
      ? path.resolve(process.env.AD_LOG_DIR)
      : app.isPackaged
        ? path.join(path.dirname(process.execPath), 'logs')
        : path.join(baseDir, '..', 'logs');
    const fallbackDir = path.join(app.getPath('userData'), 'logs');

    for (const candidate of [preferredDir, fallbackDir]) {
      try {
        fs.mkdirSync(candidate, { recursive: true });
        const probePath = path.join(candidate, '.write-test');
        fs.writeFileSync(probePath, 'ok');
        fs.rmSync(probePath, { force: true });
        return candidate;
      } catch (_error) {
        continue;
      }
    }

    return fallbackDir;
  }

  function configureLogging() {
    const logDir = resolveWritableLogDir();
    log.transports.file.level = 'info';
    log.transports.file.resolvePathFn = () => path.join(logDir, 'client-main.log');
    log.transports.file.maxSize = logMaxSizeBytes;
    log.transports.file.format = '[{y}-{m}-{d} {h}:{i}:{s}] [{level}] {text}';
    log.transports.console.format = '[{y}-{m}-{d} {h}:{i}:{s}] [{level}] {text}';
    pruneLogFiles(logDir, 'client-main', logRetentionCount);
    clientLogDir = logDir;
    diagnosticsSnapshotPath = path.join(logDir, 'client-diagnostics.json');
    process.env.AD_ACTIVE_CLIENT_LOG_DIR = logDir;
    return { clientLogDir, diagnosticsSnapshotPath };
  }

  function logUnhandledError(label, error) {
    if (error instanceof Error) {
      log.error(label, {
        message: error.message,
        stack: error.stack,
        name: error.name,
      });
      return;
    }
    log.error(label, error);
  }

  function logStructured(label, payload = {}, level = 'info') {
    const logger = typeof log[level] === 'function' ? log[level].bind(log) : log.info.bind(log);
    logger(label, {
      machineId,
      ...payload,
    });
  }

  function createTraceId(prefix = 'trace') {
    return `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
  }

  function summarizePlaylistForLog(payload = {}) {
    const items = Array.isArray(payload.items) ? payload.items : [];
    return {
      syncId: payload.syncId || null,
      mode: payload.mode || 'loop',
      applyStrategy: payload.applyStrategy || 'immediate',
      itemCount: items.length,
      items: items.slice(0, 10).map((item) => ({
        type: item?.type || null,
        path: item?.path || item?.fileName || null,
        originalSrc: item?.originalSrc || item?.src || null,
        durationMs: typeof item?.durationMs === 'number' ? item.durationMs : null,
        folderPlayMode: item?.folderPlayMode || null,
      })),
    };
  }

  function logClientEvent(event, details = {}, level = 'info') {
    const ctx = getRuntimeContext();
    logStructured(event, {
      service: 'client',
      event,
      playlistSyncId: details.playlistSyncId || ctx.currentPlaylistSyncId || null,
      commandId: details.commandId || ctx.lastCommandContext?.commandId || null,
      ...details,
    }, level);
  }

  function buildClientDiagnosticsSnapshot() {
    const ctx = getRuntimeContext();
    const playback = ctx.currentPlaybackState || { items: [] };
    return {
      generatedAt: new Date().toISOString(),
      machineId,
      appVersion: app.getVersion(),
      logDir: clientLogDir,
      diagnosticsSnapshotPath,
      currentPlaylistSyncId: ctx.currentPlaylistSyncId,
      serverInfo: ctx.serverInfo,
      pendingPairingCode: ctx.pendingPairingCode,
      lastCommandContext: ctx.lastCommandContext,
      playback: {
        mode: playback.mode || null,
        applyStrategy: playback.applyStrategy || null,
        itemCount: Array.isArray(playback.items) ? playback.items.length : 0,
        firstItems: Array.isArray(playback.items)
          ? playback.items.slice(0, 10).map((item) => ({
            type: item?.type || null,
            src: item?.src || null,
            originalSrc: item?.originalSrc || null,
            path: item?.path || null,
            durationMs: typeof item?.durationMs === 'number' ? item.durationMs : null,
          }))
          : [],
      },
      status: ctx.lastStatusSnapshot,
      activeDownloads: ctx.activeDownloads,
      runtime: {
        localMediaLibraryRoot: ctx.localMediaLibraryRoot,
        sharedMediaStagingRoot: ctx.sharedMediaStagingRoot,
        cacheRoot: ctx.cacheRoot,
        installerCacheRoot: ctx.installerCacheRoot,
        controlRoot: ctx.controlRoot,
        isPackaged: app.isPackaged,
      },
      diskSnapshot: ctx.latestDiskSnapshot,
    };
  }

  function writeClientDiagnosticsSnapshot(reason = 'manual', force = false) {
    if (!diagnosticsSnapshotPath) {
      return null;
    }
    const now = Date.now();
    if (!force && now - lastDiagnosticsWriteAt < 1000) {
      return diagnosticsSnapshotPath;
    }
    const payload = {
      reason,
      ...buildClientDiagnosticsSnapshot(),
    };
    try {
      fs.mkdirSync(path.dirname(diagnosticsSnapshotPath), { recursive: true });
      fs.writeFileSync(diagnosticsSnapshotPath, JSON.stringify(payload, null, 2));
      lastDiagnosticsWriteAt = now;
      return diagnosticsSnapshotPath;
    } catch (error) {
      log.warn('Failed to write client diagnostics snapshot', {
        reason,
        message: error?.message || String(error),
      });
      return null;
    }
  }

  return {
    getClientLogDir: () => clientLogDir,
    getDiagnosticsSnapshotPath: () => diagnosticsSnapshotPath,
    resolveWritableLogDir,
    configureLogging,
    pruneLogFiles,
    logUnhandledError,
    logStructured,
    createTraceId,
    summarizePlaylistForLog,
    logClientEvent,
    buildClientDiagnosticsSnapshot,
    writeClientDiagnosticsSnapshot,
  };
}

module.exports = createClientDiagnostics;
