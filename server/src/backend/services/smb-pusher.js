const fs = require('fs');
const path = require('path');
const { pipeline } = require('stream/promises');
const { execFile } = require('child_process');
const log = require('electron-log');

/**
 * Create SMB staging push & remote-start service for AdServer.
 */
function createSmbPusher(server, options) {
  const {
    mediaRoot,
    clientPushShareName = 'screen',
    clientPushSubdir = path.join('client', 'media-staging'),
    remoteStartTaskName = 'AdvertisingScreenClient',
    cooldownMs = Number(process.env.AD_SMB_FAILURE_COOLDOWN_MS || 5 * 60 * 1000),
  } = options;

  const smbFailureCache = new Map();

  function isSmbCircuitOpen(machineId, now = Date.now()) {
    const entry = smbFailureCache.get(machineId);
    if (!entry) {
      return false;
    }
    if (now - entry.failedAt >= cooldownMs) {
      smbFailureCache.delete(machineId);
      return false;
    }
    return true;
  }

  function recordSmbFailure(machineId, error, now = Date.now()) {
    const prev = smbFailureCache.get(machineId);
    smbFailureCache.set(machineId, {
      failedAt: now,
      error: error?.message || String(error || 'SMB error'),
      failures: (prev?.failures || 0) + 1,
    });
  }

  function clearSmbCircuit(machineId) {
    smbFailureCache.delete(machineId);
  }

  function getClientPushRoot(machineId) {
    const device = machineId ? server.discoveredDevices.get(machineId) : null;
    if (!device?.ip) {
      return null;
    }
    return `\\\\${device.ip}\\${clientPushShareName}\\${clientPushSubdir.replace(/[\\/]+/g, '\\')}`;
  }

  function getClientPushTargetPath(machineId, fileName) {
    const pushRoot = getClientPushRoot(machineId);
    if (!pushRoot) {
      return null;
    }
    return path.join(pushRoot, ...server.normalizeAssetRelativePath(fileName || '').split('/'));
  }

  function getClientControlRoot(machineId) {
    const device = machineId ? server.discoveredDevices.get(machineId) : null;
    if (!device?.ip) {
      return null;
    }
    return `\\\\${device.ip}\\${clientPushShareName}\\client\\control`;
  }

  function getClientRemoteStartTriggerPath(machineId) {
    const controlRoot = getClientControlRoot(machineId);
    return controlRoot ? path.join(controlRoot, 'start-request.json') : null;
  }

  function getClientPushMetaPath(machineId, fileName) {
    const targetPath = getClientPushTargetPath(machineId, fileName);
    return targetPath ? `${targetPath}.meta.json` : null;
  }

  function readClientPushMeta(machineId, fileName) {
    const metaPath = getClientPushMetaPath(machineId, fileName);
    if (!metaPath || !fs.existsSync(metaPath)) {
      return null;
    }
    try {
      return JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    } catch (_error) {
      return null;
    }
  }

  function writeClientPushMeta(machineId, fileName, payload) {
    const metaPath = getClientPushMetaPath(machineId, fileName);
    if (!metaPath) {
      return;
    }
    fs.mkdirSync(path.dirname(metaPath), { recursive: true });
    fs.writeFileSync(metaPath, JSON.stringify(payload, null, 2));
  }

  function remoteStartClient(machineId) {
    const device = server.discoveredDevices.get(machineId);
    if (!device?.ip) {
      return Promise.reject(new Error(`Device IP is unavailable for ${machineId}`));
    }
    if (!server.remoteStartUser || !server.remoteStartPassword) {
      return Promise.reject(new Error('Remote start credentials are not configured on the server'));
    }

    const fallbackToShareTrigger = (reasonMessage) => {
      const triggerPath = getClientRemoteStartTriggerPath(machineId);
      if (!triggerPath) {
        throw new Error(reasonMessage || `Client control path is unavailable for ${machineId}`);
      }
      fs.mkdirSync(path.dirname(triggerPath), { recursive: true });
      fs.writeFileSync(triggerPath, JSON.stringify({
        machineId,
        requestedAt: new Date().toISOString(),
        requestedBy: 'server',
        reason: reasonMessage || 'scheduled-task-access-denied',
      }, null, 2));
      log.info('Remote start trigger file written', {
        machineId,
        ip: device.ip,
        triggerPath,
      });
      return {
        machineId,
        ip: device.ip,
        triggerPath,
        mode: 'share-trigger',
      };
    };

    return new Promise((resolve, reject) => {
      const args = [
        '/Run',
        '/S', device.ip,
        '/U', server.remoteStartUser,
        '/P', server.remoteStartPassword,
        '/TN', remoteStartTaskName,
      ];

      execFile('schtasks.exe', args, (error, stdout, stderr) => {
        if (error) {
          const reason = stderr?.trim() || stdout?.trim() || error.message;
          try {
            resolve(fallbackToShareTrigger(reason));
          } catch (fallbackError) {
            log.warn('Remote start fallback failed', {
              machineId,
              ip: device.ip,
              message: fallbackError.message,
            });
            reject(fallbackError);
          }
          return;
        }

        log.info('Remote start client triggered', {
          machineId,
          ip: device.ip,
          taskName: remoteStartTaskName,
        });
        resolve({
          machineId,
          ip: device.ip,
          taskName: remoteStartTaskName,
          output: stdout.trim(),
        });
      });
    });
  }

  async function copyAssetToClient(machineId, fileName, expectedSha256 = null) {
    const normalizedFileName = server.normalizeAssetRelativePath(fileName || '');
    const sourcePath = path.join(mediaRoot, normalizedFileName);
    const targetPath = getClientPushTargetPath(machineId, normalizedFileName);

    if (!targetPath) {
      throw new Error(`Client push path is unavailable for ${machineId}`);
    }
    if (!fs.existsSync(sourcePath)) {
      throw new Error(`Asset not found for push: ${normalizedFileName}`);
    }

    const sourceStats = await fs.promises.stat(sourcePath);
    await fs.promises.mkdir(path.dirname(targetPath), { recursive: true });
    try {
      const targetStats = await fs.promises.stat(targetPath);
      if (targetStats.size === sourceStats.size) {
        const existingMeta = readClientPushMeta(machineId, normalizedFileName);
        if (
          existingMeta
          && Number(existingMeta.size || 0) === sourceStats.size
          && (!expectedSha256 || existingMeta.sha256 === expectedSha256)
        ) {
          return { skipped: true, size: sourceStats.size, targetPath };
        }
        if (!expectedSha256 && !existingMeta) {
          return { skipped: true, size: sourceStats.size, targetPath };
        }
        if (expectedSha256 && server.createFileHash(targetPath) === expectedSha256) {
          writeClientPushMeta(machineId, normalizedFileName, {
            fileName: normalizedFileName,
            size: sourceStats.size,
            sha256: expectedSha256,
            updatedAt: new Date().toISOString(),
          });
          return { skipped: true, size: sourceStats.size, targetPath };
        }
      }
    } catch (_error) {
      // target missing, continue with copy
    }

    await pipeline(
      fs.createReadStream(sourcePath, { highWaterMark: 4 * 1024 * 1024 }),
      fs.createWriteStream(targetPath, { highWaterMark: 4 * 1024 * 1024 })
    );
    writeClientPushMeta(machineId, normalizedFileName, {
      fileName: normalizedFileName,
      size: sourceStats.size,
      sha256: expectedSha256 || server.createFileHash(sourcePath),
      updatedAt: new Date().toISOString(),
    });
    return { skipped: false, size: sourceStats.size, targetPath };
  }

  async function pushPlaylistAssetsToDevice(machineId, playlist) {
    const syncId = playlist?.syncId || server.createTraceId('playlist');
    const folderExpansions = new Map();
    const mediaItems = Array.isArray(playlist?.items)
      ? playlist.items.flatMap((item) => {
        if (!item) {
          return [];
        }
        if (item.type === 'folder' && item.path) {
          const expandedItems = server.getAssetCatalog(item.path)
            .filter((asset) => ['image', 'video', 'text'].includes(asset.type))
            .map((asset) => ({
              ...asset,
              ...(asset.type === 'image' && typeof item.durationMs === 'number'
                ? { durationMs: item.durationMs }
                : {}),
            }));
          folderExpansions.set(item.path, expandedItems);
          return expandedItems;
        }
        if (item.fileName && ['image', 'video', 'text'].includes(item.type)) {
          return [item];
        }
        return [];
      })
      : [];

    if (!mediaItems.length) {
      return playlist;
    }

    if (isSmbCircuitOpen(machineId)) {
      const cached = smbFailureCache.get(machineId);
      throw new Error(`SMB circuit breaker open for ${machineId} (cooldown after: ${cached?.error || 'failure'})`);
    }

    const startedAt = new Date().toISOString();
    const totalBytes = mediaItems.reduce((sum, item) => sum + Number(item.size || 0), 0);
    let transferredBytes = 0;
    const startedMs = Date.now();

    try {
      for (const item of mediaItems) {
        const itemStartedMs = Date.now();
        server.logEvent('playlist_asset_push_started', {
          category: 'playlist',
          syncId,
          machineId,
          fileName: item.fileName,
          size: item.size || null,
          targetPath: getClientPushTargetPath(machineId, item.fileName),
        });
        server.updateDevice(machineId, {
          downloadStatus: {
            ...((server.discoveredDevices.get(machineId) || {}).downloadStatus || {}),
            push: {
              scope: 'push',
              state: 'downloading',
              fileName: item.fileName,
              percent: totalBytes > 0 ? Number(((transferredBytes / totalBytes) * 100).toFixed(1)) : null,
              downloadedBytes: transferredBytes,
              totalBytes,
              bytesPerSecond: transferredBytes > 0 ? Number((transferredBytes / Math.max((Date.now() - startedMs) / 1000, 0.1)).toFixed(0)) : null,
              startedAt,
              updatedAt: new Date().toISOString(),
              targetPath: getClientPushTargetPath(machineId, item.fileName),
              error: null,
            },
          },
        });

        const result = await copyAssetToClient(machineId, item.fileName, item.sha256 || null);
        transferredBytes += Number(item.size || result.size || 0);
        server.logEvent('playlist_asset_push_completed', {
          category: 'playlist',
          syncId,
          machineId,
          fileName: item.fileName,
          skipped: result.skipped,
          size: result.size,
          durationMs: Date.now() - itemStartedMs,
          targetPath: result.targetPath,
        });
      }
    } catch (error) {
      recordSmbFailure(machineId, error);
      server.logEvent('playlist_asset_push_failed', {
        category: 'playlist',
        syncId,
        machineId,
        transferredBytes,
        totalBytes,
        error: error.message,
      }, 'warn');
      server.updateDevice(machineId, {
        downloadStatus: {
          ...((server.discoveredDevices.get(machineId) || {}).downloadStatus || {}),
          push: {
            scope: 'push',
            state: 'failed',
            fileName: mediaItems.find(Boolean)?.fileName || null,
            percent: totalBytes > 0 ? Number(((transferredBytes / totalBytes) * 100).toFixed(1)) : null,
            downloadedBytes: transferredBytes,
            totalBytes,
            bytesPerSecond: null,
            startedAt,
            updatedAt: new Date().toISOString(),
            targetPath: getClientPushTargetPath(machineId, mediaItems.find(Boolean)?.fileName || ''),
            error: error.message,
          },
        },
      });
      throw error;
    }

    const copiedItems = new Map(mediaItems.map((item) => [
      item.fileName,
      {
        ...item,
        pushedRelativePath: item.fileName,
        pushMode: 'server-copy',
      },
    ]));

    server.updateDevice(machineId, {
      downloadStatus: {
        ...((server.discoveredDevices.get(machineId) || {}).downloadStatus || {}),
        push: {
          scope: 'push',
          state: 'completed',
          fileName: mediaItems[mediaItems.length - 1].fileName,
          percent: 100,
          downloadedBytes: transferredBytes,
          totalBytes,
          bytesPerSecond: null,
          startedAt,
          updatedAt: new Date().toISOString(),
          targetPath: getClientPushTargetPath(machineId, mediaItems[mediaItems.length - 1].fileName),
          skipped: transferredBytes === 0,
          error: null,
        },
      },
    });

    clearSmbCircuit(machineId);
    server.logEvent('playlist_asset_push_batch_completed', {
      category: 'playlist',
      syncId,
      machineId,
      assetCount: mediaItems.length,
      transferredBytes,
      totalBytes,
      durationMs: Date.now() - startedMs,
    });

    return {
      ...playlist,
      syncId,
      items: (playlist.items || []).map((item) => {
        if (item?.type === 'folder' && item.path) {
          const expandedItems = folderExpansions.get(item.path) || [];
          return {
            ...item,
            entries: expandedItems.map((asset) => copiedItems.get(asset.fileName) || asset),
          };
        }
        return copiedItems.get(item?.fileName) || item;
      }),
    };
  }

  return {
    remoteStartClient,
    getClientPushRoot,
    getClientPushTargetPath,
    getClientControlRoot,
    getClientRemoteStartTriggerPath,
    getClientPushMetaPath,
    readClientPushMeta,
    writeClientPushMeta,
    copyAssetToClient,
    pushPlaylistAssetsToDevice,
    isSmbCircuitOpen,
    clearSmbCircuit,
  };
}

module.exports = createSmbPusher;
