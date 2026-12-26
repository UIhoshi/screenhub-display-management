const VIRTUAL_NIC_PATTERN = /vethernet|wsl|hyper-v|vmware|vmnet|virtualbox|vbox|docker|tailscale|zerotier|loopback|teredo|isatap|wireguard|nordlynx|hamachi|bluetooth/i;

function isVirtualInterfaceName(name) {
  return VIRTUAL_NIC_PATTERN.test(String(name || ''));
}

function isPrivateLanIp(address) {
  const parts = String(address || '').split('.').map((part) => Number(part));
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return false;
  }

  return (
    parts[0] === 10 ||
    (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) ||
    (parts[0] === 192 && parts[1] === 168)
  );
}

function isLinkLocalIp(address) {
  return String(address || '').startsWith('169.254.');
}

function ipv4ToInt(ip) {
  const parts = String(ip || '').split('.').map((part) => Number(part));
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return null;
  }
  return (((parts[0] << 24) >>> 0) + ((parts[1] << 16) >>> 0) + ((parts[2] << 8) >>> 0) + (parts[3] >>> 0)) >>> 0;
}

function intToIpv4(num) {
  const unsigned = num >>> 0;
  return [
    (unsigned >>> 24) & 255,
    (unsigned >>> 16) & 255,
    (unsigned >>> 8) & 255,
    unsigned & 255,
  ].join('.');
}

function computeSubnetBroadcast(address, netmask) {
  const ipInt = ipv4ToInt(address);
  const maskInt = ipv4ToInt(netmask || '255.255.255.0');
  if (ipInt === null || maskInt === null) {
    return null;
  }
  return intToIpv4((ipInt | (~maskInt >>> 0)) >>> 0);
}

function getNetworkInterfacesInfo(networkInterfacesFn) {
  const interfaces = typeof networkInterfacesFn === 'function' ? networkInterfacesFn() : {};
  const list = [];

  for (const [name, entries] of Object.entries(interfaces || {})) {
    for (const entry of entries || []) {
      if (!entry || entry.family !== 'IPv4' || entry.internal) {
        continue;
      }
      const address = entry.address;
      const netmask = entry.netmask || '255.255.255.0';
      const isVirtual = isVirtualInterfaceName(name);
      const isPrivate = isPrivateLanIp(address);
      const isLinkLocal = isLinkLocalIp(address);
      const broadcast = computeSubnetBroadcast(address, netmask);
      const rank = (isVirtual ? 0 : 100) + (isPrivate ? 20 : 0) + (isLinkLocal ? -50 : 0);
      list.push({
        name,
        address,
        netmask,
        broadcast,
        isVirtual,
        isPrivate,
        isLinkLocal,
        rank,
      });
    }
  }

  return list.sort((left, right) => right.rank - left.rank);
}

function getBroadcastTargets(networkInterfacesFn) {
  const entries = getNetworkInterfacesInfo(networkInterfacesFn).filter((entry) => !entry.isLinkLocal);
  const physicalPrivate = entries.filter((entry) => !entry.isVirtual && entry.isPrivate && entry.broadcast);
  const source = physicalPrivate.length ? physicalPrivate : entries.filter((entry) => Boolean(entry.broadcast));
  const targets = new Set(source.map((entry) => entry.broadcast));
  targets.add('255.255.255.255');
  return Array.from(targets);
}

function getLanScanPrefixes(networkInterfacesFn) {
  const entries = getNetworkInterfacesInfo(networkInterfacesFn).filter((entry) => !entry.isLinkLocal);
  const physicalPrivate = entries.filter((entry) => !entry.isVirtual && entry.isPrivate);
  const source = physicalPrivate.length ? physicalPrivate : entries.filter((entry) => entry.isPrivate);
  const seen = new Set();
  const result = [];

  for (const entry of source) {
    const octets = String(entry.address || '').split('.');
    if (octets.length !== 4) {
      continue;
    }
    const prefix = `${octets[0]}.${octets[1]}.${octets[2]}.`;
    if (seen.has(prefix)) {
      continue;
    }
    seen.add(prefix);
    result.push({
      prefix,
      selfHost: Number(octets[3]),
      localIp: entry.address,
      interfaceName: entry.name,
    });
  }

  return result;
}

function resolvePreferredLocalIp(networkInterfacesFn) {
  const ranked = getNetworkInterfacesInfo(networkInterfacesFn);
  return ranked[0]?.address || null;
}

function takeCpuSnapshot(cpusFn) {
  const cpus = typeof cpusFn === 'function' ? cpusFn() : [];
  return cpus.map((cpu) => ({ ...cpu.times }));
}

function computeCpuPercent(previousSnapshot, currentSnapshot) {
  if (!Array.isArray(previousSnapshot) || !Array.isArray(currentSnapshot) || !previousSnapshot.length) {
    return null;
  }

  let idleDelta = 0;
  let totalDelta = 0;
  for (let index = 0; index < currentSnapshot.length; index += 1) {
    const previous = previousSnapshot[index];
    const current = currentSnapshot[index];
    if (!previous || !current) {
      continue;
    }

    const previousTotal = Object.values(previous).reduce((sum, value) => sum + value, 0);
    const currentTotal = Object.values(current).reduce((sum, value) => sum + value, 0);
    idleDelta += current.idle - previous.idle;
    totalDelta += currentTotal - previousTotal;
  }

  if (totalDelta <= 0) {
    return null;
  }

  return Math.max(0, Math.min(100, Number((((totalDelta - idleDelta) / totalDelta) * 100).toFixed(1))));
}

function calculateDirectoryUsage(fs, path, directoryPath) {
  if (!fs.existsSync(directoryPath)) {
    return 0;
  }

  return fs.readdirSync(directoryPath, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .reduce((total, entry) => total + fs.statSync(path.join(directoryPath, entry.name)).size, 0);
}

function createSystemMonitor(deps) {
  const {
    path,
    os,
    execFile,
    log,
    getLocalMediaLibraryRoot,
  } = deps;

  let previousCpuSnapshot = null;
  let diskSnapshotLoadedAt = 0;
  let diskSnapshotInFlight = null;
  let latestDiskSnapshot = {
    diskUsage: null,
    storageDevices: [],
  };

  function resetCpuSnapshot() {
    previousCpuSnapshot = takeCpuSnapshot(() => os.cpus());
    return previousCpuSnapshot;
  }

  function calculateCpuPercent() {
    const currentSnapshot = takeCpuSnapshot(() => os.cpus());
    const percent = computeCpuPercent(previousCpuSnapshot, currentSnapshot);
    previousCpuSnapshot = currentSnapshot;
    return percent;
  }

  function getCurrentStorageDrive() {
    const resolved = path.resolve(getLocalMediaLibraryRoot());
    return path.parse(resolved).root.replace(/[\\/]+$/, '').toUpperCase();
  }

  function getLatestDiskSnapshot() {
    return latestDiskSnapshot;
  }

  function refreshDiskSnapshot(force = false) {
    const now = Date.now();
    if (!force && latestDiskSnapshot.diskUsage && now - diskSnapshotLoadedAt < 30000) {
      return Promise.resolve(latestDiskSnapshot);
    }
    if (diskSnapshotInFlight) {
      return diskSnapshotInFlight;
    }

    const script = "$drives = Get-CimInstance Win32_LogicalDisk -Filter \"DriveType=3\" | Select-Object DeviceID, Size, FreeSpace; $drives | ConvertTo-Json -Compress";
    diskSnapshotInFlight = new Promise((resolve) => {
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], (error, stdout) => {
        if (error) {
          log.warn('Failed to refresh disk snapshot', error);
          diskSnapshotInFlight = null;
          resolve(latestDiskSnapshot);
          return;
        }

        try {
          const parsed = JSON.parse(stdout.trim() || '[]');
          const items = Array.isArray(parsed) ? parsed : [parsed];
          const storageDevices = items
            .filter(Boolean)
            .map((item) => {
              const totalBytes = Number(item.Size || 0);
              const freeBytes = Number(item.FreeSpace || 0);
              const usedBytes = Math.max(0, totalBytes - freeBytes);
              return {
                drive: String(item.DeviceID || '').toUpperCase(),
                totalBytes,
                freeBytes,
                usedBytes,
                percent: totalBytes > 0 ? Number(((usedBytes / totalBytes) * 100).toFixed(1)) : null,
              };
            });
          const currentDrive = getCurrentStorageDrive();
          latestDiskSnapshot = {
            diskUsage: storageDevices.find((item) => item.drive === currentDrive) || null,
            storageDevices,
          };
          diskSnapshotLoadedAt = Date.now();
        } catch (parseError) {
          log.warn('Failed to parse disk snapshot', parseError);
        }

        diskSnapshotInFlight = null;
        resolve(latestDiskSnapshot);
      });
    });

    return diskSnapshotInFlight;
  }

  function checkEnvironment(softwareName) {
    const safeName = String(softwareName || '').replace(/'/g, "''");
    const script = `Get-ItemProperty HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\* | Where-Object { $_.DisplayName -like '*${safeName}*' } | Select-Object -ExpandProperty DisplayName`;
    return new Promise((resolve) => {
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], (error, stdout) => {
        if (error) {
          log.warn('Environment check failed', error);
          resolve(false);
          return;
        }
        resolve(Boolean(stdout.trim()));
      });
    });
  }

  async function checkEnvironmentDetailed(softwareName) {
    const installed = await checkEnvironment(softwareName);
    return {
      softwareName,
      installed,
    };
  }

  return {
    resetCpuSnapshot,
    calculateCpuPercent,
    getCurrentStorageDrive,
    getLatestDiskSnapshot,
    refreshDiskSnapshot,
    checkEnvironment,
    checkEnvironmentDetailed,
  };
}

module.exports = {
  isVirtualInterfaceName,
  isPrivateLanIp,
  isLinkLocalIp,
  ipv4ToInt,
  intToIpv4,
  computeSubnetBroadcast,
  getNetworkInterfacesInfo,
  getBroadcastTargets,
  getLanScanPrefixes,
  resolvePreferredLocalIp,
  takeCpuSnapshot,
  computeCpuPercent,
  calculateDirectoryUsage,
  createSystemMonitor,
};
