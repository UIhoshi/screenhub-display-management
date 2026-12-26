const fs = require('fs');
const path = require('path');

function normalizeGroupList(groups) {
  const raw = Array.isArray(groups)
    ? groups
    : String(groups || '').split(/[,;]+/);
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    const clean = String(item || '').trim();
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out;
}

function serializeDeviceProfile(device) {
  return {
    machineId: device.machineId,
    deviceName: device.deviceName || device.machineId,
    platform: device.platform || '',
    ip: device.ip || null,
    serverIp: device.serverIp || null,
    approved: Boolean(device.approved),
    groups: normalizeGroupList(device.groups || []),
    lastSeen: device.lastSeen || null,
    clientVersion: device.clientVersion || null,
    mediaLibraryPath: device.mediaLibraryPath || null,
    lastScreenshotUrl: device.lastScreenshotUrl || null,
    screenshotUpdatedAt: device.screenshotUpdatedAt || null,
  };
}

function createDeviceRegistry({ registryPath }) {
  function loadInitialDevices(approvedSet = new Set()) {
    const devices = new Map();
    try {
      if (!fs.existsSync(registryPath)) {
        return devices;
      }
      const raw = JSON.parse(fs.readFileSync(registryPath, 'utf8'));
      const entries = Array.isArray(raw) ? raw : Object.values(raw || {});
      for (const item of entries) {
        if (!item || !item.machineId) {
          continue;
        }
        devices.set(item.machineId, {
          ...serializeDeviceProfile(item),
          approved: approvedSet.has(item.machineId) || Boolean(item.approved),
          connected: false,
        });
      }
    } catch (_error) {
      // Ignore corrupt registry and start clean.
    }
    return devices;
  }

  function saveDevices(devicesMap) {
    try {
      fs.mkdirSync(path.dirname(registryPath), { recursive: true });
      const list = Array.from(devicesMap.values()).map(serializeDeviceProfile);
      fs.writeFileSync(registryPath, JSON.stringify(list, null, 2));
    } catch (_error) {
      // Best-effort persistence.
    }
  }

  function setDeviceGroups(devicesMap, machineId, groups) {
    const existing = devicesMap.get(machineId);
    if (!existing) {
      return null;
    }
    const normalized = normalizeGroupList(groups);
    const updated = {
      ...existing,
      groups: normalized,
    };
    devicesMap.set(machineId, updated);
    saveDevices(devicesMap);
    return updated;
  }

  return {
    loadInitialDevices,
    saveDevices,
    setDeviceGroups,
  };
}

module.exports = {
  normalizeGroupList,
  serializeDeviceProfile,
  createDeviceRegistry,
};
