function createProcessGuard(deps) {
  const {
    fs,
    path,
    execFileSync,
    app,
    log,
    writeBootstrapCrash,
  } = deps;

  function migrateLegacyRuntimeDirectory(legacyPath, nextPath) {
    if (!app.isPackaged || legacyPath === nextPath || !fs.existsSync(legacyPath)) {
      return;
    }
    try {
      fs.mkdirSync(nextPath, { recursive: true });
      fs.cpSync(legacyPath, nextPath, { recursive: true, force: true });
    } catch (error) {
      log.warn('Failed to migrate legacy runtime directory', {
        legacyPath,
        nextPath,
        message: error?.message || String(error),
      });
    }
  }

  function normalizeComparablePath(targetPath) {
    return path.resolve(String(targetPath || '')).replace(/[\\/]+$/, '').toLowerCase();
  }

  function removeDirectoryIfExists(targetPath, label) {
    if (!targetPath || !fs.existsSync(targetPath)) {
      return false;
    }
    try {
      fs.rmSync(targetPath, { recursive: true, force: true });
      log.info(`Removed ${label}`, { targetPath });
      return true;
    } catch (error) {
      log.warn(`Failed to remove ${label}`, {
        targetPath,
        message: error?.message || String(error),
      });
      return false;
    }
  }

  function terminateConflictingClientProcessesSync() {
    if (process.platform !== 'win32' || !app.isPackaged) {
      return;
    }
    try {
      const script = [
        `$currentPid = ${process.pid}`,
        "Get-CimInstance Win32_Process -Filter \"Name = 'AdvertisingScreenClient.exe'\" |",
        "Where-Object { $_.ProcessId -ne $currentPid } |",
        "ForEach-Object {",
        "  try {",
        "    Stop-Process -Id $_.ProcessId -Force -ErrorAction Stop",
        "    [PSCustomObject]@{ pid = $_.ProcessId; path = $_.ExecutablePath }",
        "  } catch { }",
        "} | ConvertTo-Json -Compress",
      ].join(' ');
      const output = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      }).trim();
      if (output) {
        writeBootstrapCrash(`terminated conflicting client processes: ${output}`);
      }
    } catch (_error) {
      // Startup self-heal must never block the main process lock acquisition.
    }
  }

  function cleanupLegacyClientArtifactsOnStartup({
    cleanupAutoLaunchArtifacts,
    legacyPackagedRuntimeRoot,
    defaultPerUserInstallRoot,
  }) {
    if (process.platform !== 'win32' || !app.isPackaged) {
      return;
    }

    cleanupAutoLaunchArtifacts().catch((error) => {
      log.warn('Failed to clean auto launch artifacts during startup', {
        message: error?.message || String(error),
      });
    });

    const currentExecDir = path.dirname(process.execPath);
    const currentExecDirNormalized = normalizeComparablePath(currentExecDir);
    const defaultInstallNormalized = normalizeComparablePath(defaultPerUserInstallRoot);

    removeDirectoryIfExists(path.join(legacyPackagedRuntimeRoot, 'media-library'), 'legacy media-library directory');
    removeDirectoryIfExists(path.join(legacyPackagedRuntimeRoot, 'media-staging'), 'legacy media-staging directory');
    removeDirectoryIfExists(path.join(legacyPackagedRuntimeRoot, 'control'), 'legacy control directory');

    if (currentExecDirNormalized !== defaultInstallNormalized) {
      removeDirectoryIfExists(defaultPerUserInstallRoot, 'conflicting per-user installed client directory');
    }
  }

  return {
    migrateLegacyRuntimeDirectory,
    normalizeComparablePath,
    removeDirectoryIfExists,
    terminateConflictingClientProcessesSync,
    cleanupLegacyClientArtifactsOnStartup,
  };
}

module.exports = createProcessGuard;
