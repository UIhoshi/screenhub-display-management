const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

/**
 * Create diagnostics snapshot and support-package export service for AdServer.
 */
function createDiagnosticsService(server, options) {
  const {
    diagnosticsRoot,
    storageRoot,
    retentionCount = 10,
    ports,
    paths,
  } = options;

  function buildDiagnosticsSnapshot(machineId = null) {
    const targetMachineId = machineId ? String(machineId).trim() : null;
    const discoveredDevices = Array.from(server.discoveredDevices.values());
    const filteredDevices = targetMachineId
      ? discoveredDevices.filter((device) => device.machineId === targetMachineId)
      : discoveredDevices;
    const connectedClients = targetMachineId
      ? Array.from(server.clients.keys()).filter((id) => id === targetMachineId)
      : Array.from(server.clients.keys());
    const approvedDevices = targetMachineId
      ? Array.from(server.approvedDevices).filter((id) => id === targetMachineId)
      : Array.from(server.approvedDevices).sort();
    const devicePlaylists = server.loadDevicePlaylists();
    const deviceSettings = server.loadDeviceSettings();

    return {
      generatedAt: new Date().toISOString(),
      machineId: targetMachineId,
      logDir: server.logDir,
      storageRoot,
      ports,
      approvedDevices,
      connectedClients,
      discoveredDevices: filteredDevices,
      activePlaylist: server.getResolvedPlaylist(targetMachineId),
      devicePlaylists: targetMachineId
        ? { [targetMachineId]: devicePlaylists[targetMachineId] || null }
        : devicePlaylists,
      deviceSettings: targetMachineId
        ? { [targetMachineId]: deviceSettings[targetMachineId] || null }
        : deviceSettings,
      latestClientRelease: server.getLatestClientRelease(),
      installerCatalog: server.getInstallerCatalog(),
      latestDiagnosticsExport: server.latestDiagnosticsExport,
    };
  }

  function writeDiagnosticsSnapshot(reason = 'manual', force = false, machineId = null) {
    const now = Date.now();
    const snapshotFileName = machineId ? `server-diagnostics-${machineId}.json` : 'server-diagnostics.json';
    if (!force && !machineId && now - server.lastDiagnosticsWriteAt < 1000) {
      return path.join(diagnosticsRoot, snapshotFileName);
    }
    const snapshotPath = path.join(diagnosticsRoot, snapshotFileName);
    const payload = {
      reason,
      ...buildDiagnosticsSnapshot(machineId),
    };
    fs.writeFileSync(snapshotPath, JSON.stringify(payload, null, 2));
    if (!machineId) {
      server.lastDiagnosticsWriteAt = now;
    }
    return snapshotPath;
  }

  function pruneDiagnosticExports() {
    try {
      const entries = fs.readdirSync(diagnosticsRoot, { withFileTypes: true })
        .filter((entry) => entry.isFile() && entry.name.startsWith('support-package-') && entry.name.endsWith('.zip'))
        .map((entry) => {
          const fullPath = path.join(diagnosticsRoot, entry.name);
          const stats = fs.statSync(fullPath);
          return { fullPath, mtimeMs: stats.mtimeMs };
        })
        .sort((left, right) => right.mtimeMs - left.mtimeMs);
      for (const stale of entries.slice(Math.max(retentionCount, 1))) {
        fs.rmSync(stale.fullPath, { force: true });
      }
    } catch (_error) {
      // Best-effort pruning.
    }
  }

  async function exportDiagnosticsPackage(machineId = null) {
    const normalizedMachineId = machineId ? String(machineId).trim() : null;
    if (normalizedMachineId && !server.discoveredDevices.has(normalizedMachineId)) {
      throw new Error(`Unknown device: ${normalizedMachineId}`);
    }
    const exportId = server.createTraceId(normalizedMachineId ? `support_${normalizedMachineId}` : 'support');
    const exportRoot = path.join(diagnosticsRoot, exportId);
    const logsTargetDir = path.join(exportRoot, 'logs');
    fs.mkdirSync(logsTargetDir, { recursive: true });

    const snapshotPath = writeDiagnosticsSnapshot('export', true, normalizedMachineId);
    fs.copyFileSync(
      snapshotPath,
      path.join(exportRoot, normalizedMachineId ? `device-diagnostics-${normalizedMachineId}.json` : 'server-diagnostics.json')
    );

    const copyIfExists = [
      [paths.playlistPath, 'playlist.json'],
      [paths.approvedDevicesPath, 'approved-devices.json'],
      [paths.deviceSettingsPath, 'device-settings.json'],
      [paths.devicePlaylistsPath, 'device-playlists.json'],
    ];
    for (const [srcPath, targetName] of copyIfExists) {
      if (fs.existsSync(srcPath)) {
        fs.copyFileSync(srcPath, path.join(exportRoot, targetName));
      }
    }

    if (server.logDir && fs.existsSync(server.logDir)) {
      for (const entry of fs.readdirSync(server.logDir, { withFileTypes: true })) {
        if (!entry.isFile()) {
          continue;
        }
        if (!entry.name.endsWith('.log') && !entry.name.includes('.log.')) {
          continue;
        }
        fs.copyFileSync(path.join(server.logDir, entry.name), path.join(logsTargetDir, entry.name));
      }
    }

    const zipPath = path.join(diagnosticsRoot, `support-package-${exportId}.zip`);
    await new Promise((resolve, reject) => {
      const script = [
        `$src = '${exportRoot.replace(/'/g, "''")}'`,
        `$dst = '${zipPath.replace(/'/g, "''")}'`,
        'if (Test-Path $dst) { Remove-Item -LiteralPath $dst -Force }',
        "Compress-Archive -LiteralPath (Join-Path $src '*') -DestinationPath $dst -Force",
      ].join('; ');
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], (error) => {
        if (error) {
          reject(error);
          return;
        }
        resolve();
      });
    });

    fs.rmSync(exportRoot, { recursive: true, force: true });
    pruneDiagnosticExports();
    server.latestDiagnosticsExport = {
      exportId,
      zipPath,
      snapshotPath,
      machineId: normalizedMachineId,
      exportedAt: new Date().toISOString(),
    };
    server.logEvent('diagnostics_package_exported', {
      category: 'diagnostics',
      exportId,
      zipPath,
      machineId: normalizedMachineId,
    });
    return {
      exportId,
      zipPath,
      snapshotPath,
      machineId: normalizedMachineId,
    };
  }

  async function openLatestDiagnosticsExportFolder() {
    const latestPath = server.latestDiagnosticsExport?.zipPath;
    if (!latestPath || !fs.existsSync(latestPath)) {
      throw new Error('No diagnostics export package available');
    }
    await new Promise((resolve, reject) => {
      execFile('explorer.exe', ['/select,', latestPath], (error) => {
        if (error) {
          reject(error);
          return;
        }
        resolve();
      });
    });
    server.logEvent('diagnostics_export_folder_opened', {
      category: 'diagnostics',
      zipPath: latestPath,
    });
    return { zipPath: latestPath };
  }

  return {
    buildDiagnosticsSnapshot,
    writeDiagnosticsSnapshot,
    pruneDiagnosticExports,
    exportDiagnosticsPackage,
    openLatestDiagnosticsExportFolder,
  };
}

module.exports = createDiagnosticsService;
