const path = require('path');

function parseManualServerEndpoint(rawInput, source = 'manual', defaults = {}) {
  const defaultHttpPort = Number(defaults.httpPort || 3000);
  const defaultWsPort = Number(defaults.wsPort || 3001);
  const raw = String(rawInput || '').trim();
  if (!raw) {
    return null;
  }

  const withProtocol = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `http://${raw}`;
  let parsed;
  try {
    parsed = new URL(withProtocol);
  } catch (_error) {
    throw new Error(`Invalid server address: ${raw}`);
  }

  const protocol = String(parsed.protocol || '').toLowerCase();
  if (!['http:', 'https:', 'ws:', 'wss:'].includes(protocol)) {
    throw new Error(`Unsupported server address protocol: ${parsed.protocol}`);
  }

  const host = String(parsed.hostname || '').trim();
  if (!host) {
    throw new Error('Server address host is required');
  }

  const explicitPort = parsed.port ? Number(parsed.port) : null;
  const httpPort = protocol === 'http:' || protocol === 'https:'
    ? explicitPort || defaultHttpPort
    : defaultHttpPort;
  const wsPort = protocol === 'ws:' || protocol === 'wss:'
    ? explicitPort || defaultWsPort
    : defaultWsPort;

  return {
    source,
    rawInput: raw,
    host,
    httpPort,
    wsPort,
    displayAddress: `${host}:${httpPort}`,
  };
}

function parseServerEndpointList(rawInput, source = 'manual', defaults = {}) {
  const raw = String(rawInput || '').trim();
  if (!raw) {
    return [];
  }
  const tokens = raw.split(/[,;]+/).map((item) => item.trim()).filter(Boolean);
  const endpoints = [];
  const seen = new Set();

  for (const token of tokens) {
    const parsed = parseManualServerEndpoint(token, source, defaults);
    if (parsed && !seen.has(parsed.displayAddress)) {
      seen.add(parsed.displayAddress);
      endpoints.push(parsed);
    }
  }
  return endpoints;
}

function normalizeManualServerConfig(config = {}, defaults = {}) {
  const raw = String(config?.manualServerAddress || '').trim();
  if (!raw) {
    return null;
  }
  const list = parseServerEndpointList(raw, 'manual-config', defaults);
  return list[0] || null;
}

function resolveFixedServerConfigFromEnv(env = process.env, defaults = {}) {
  const raw = String(env.AD_SERVER_FIXED_IP || env.AD_SERVER_HOST || '').trim();
  if (!raw) {
    return null;
  }
  const source = env.AD_SERVER_FIXED_IP ? 'env-fixed-ip' : 'env-host';
  const list = parseServerEndpointList(raw, source, defaults);
  return list[0] || null;
}

function resolveConfiguredServerEndpoints(env = process.env, config = {}, defaults = {}) {
  const rawFixed = String(env.AD_SERVER_FIXED_IP || env.AD_SERVER_HOST || '').trim();
  if (rawFixed) {
    return parseServerEndpointList(rawFixed, env.AD_SERVER_FIXED_IP ? 'env-fixed-ip' : 'env-host', defaults);
  }
  const rawManual = String(config?.manualServerAddress || '').trim();
  if (rawManual) {
    return parseServerEndpointList(rawManual, 'manual-config', defaults);
  }
  return [];
}

function resolveStableMachineId({ fs, crypto, os, userDataPath, clientConfigPath, env = process.env }) {
  const explicitId = String(env.AD_CLIENT_MACHINE_ID || '').trim();
  if (explicitId) {
    return explicitId;
  }

  const deviceIdPath = path.join(userDataPath, 'device-id.json');
  try {
    if (fs.existsSync(deviceIdPath)) {
      const parsed = JSON.parse(fs.readFileSync(deviceIdPath, 'utf8'));
      if (parsed && typeof parsed.machineId === 'string' && parsed.machineId.trim()) {
        return parsed.machineId.trim();
      }
    }
  } catch (_error) {
    // Regenerate/fallback below if corrupted.
  }

  const hostname = String(os.hostname() || 'SCREEN').trim() || 'SCREEN';
  const isExistingUpgrade = Boolean(clientConfigPath && fs.existsSync(clientConfigPath));
  const machineId = isExistingUpgrade
    ? hostname
    : `${hostname}-${crypto.randomBytes(3).toString('hex')}`;

  try {
    fs.mkdirSync(path.dirname(deviceIdPath), { recursive: true });
    fs.writeFileSync(deviceIdPath, JSON.stringify({
      machineId,
      hostname,
      createdAt: new Date().toISOString(),
    }, null, 2));
  } catch (_error) {
    // Best-effort persistence.
  }

  return machineId;
}

function createConfigStore(deps) {
  const {
    fs,
    clientConfigPath,
    defaultMediaLibraryRoot,
  } = deps;

  function loadClientConfig() {
    try {
      if (!fs.existsSync(clientConfigPath)) {
        return {};
      }
      return JSON.parse(fs.readFileSync(clientConfigPath, 'utf8')) || {};
    } catch (_error) {
      return {};
    }
  }

  function saveClientConfig(config) {
    fs.mkdirSync(path.dirname(clientConfigPath), { recursive: true });
    fs.writeFileSync(clientConfigPath, JSON.stringify(config, null, 2));
  }

  function loadLastKnownServer() {
    const config = loadClientConfig();
    const last = config.lastKnownServer;
    if (!last || !last.host) {
      return null;
    }
    return {
      host: String(last.host),
      httpPort: Number(last.httpPort || 3000),
      wsPort: Number(last.wsPort || 3001),
      source: 'last-known-server',
      displayAddress: `${last.host}:${Number(last.httpPort || 3000)}`,
    };
  }

  function saveLastKnownServer(serverInfo) {
    if (!serverInfo || !serverInfo.serverIp) {
      return;
    }
    try {
      const config = loadClientConfig();
      config.lastKnownServer = {
        host: serverInfo.serverIp,
        httpPort: Number(serverInfo.httpPort || 3000),
        wsPort: Number(serverInfo.wsPort || 3001),
        updatedAt: new Date().toISOString(),
      };
      saveClientConfig(config);
    } catch (_error) {
      // Best-effort persistence.
    }
  }

  function updateClientAutoStartConfig(enabled) {
    const config = loadClientConfig();
    config.autoStartConfig = {
      hasAsked: true,
      enabled: Boolean(enabled),
      updatedAt: new Date().toISOString(),
    };
    saveClientConfig(config);
    return config.autoStartConfig;
  }

  function resolveMediaLibraryPath(candidatePath) {
    const raw = String(candidatePath || '').trim();
    if (!raw) {
      return defaultMediaLibraryRoot;
    }
    return path.resolve(raw);
  }

  function migrateMediaLibraryPath(currentRoot, nextPath) {
    const resolvedTargetPath = resolveMediaLibraryPath(nextPath);
    const resolvedCurrentPath = resolveMediaLibraryPath(currentRoot);
    if (resolvedTargetPath === resolvedCurrentPath) {
      fs.mkdirSync(resolvedTargetPath, { recursive: true });
      return resolvedTargetPath;
    }

    fs.mkdirSync(resolvedTargetPath, { recursive: true });
    if (fs.existsSync(resolvedCurrentPath)) {
      fs.cpSync(resolvedCurrentPath, resolvedTargetPath, { recursive: true, force: true });
      const currentLower = resolvedCurrentPath.toLowerCase();
      const targetLower = resolvedTargetPath.toLowerCase();
      if (!targetLower.startsWith(`${currentLower}${path.sep}`) && !currentLower.startsWith(`${targetLower}${path.sep}`)) {
        fs.rmSync(resolvedCurrentPath, { recursive: true, force: true });
      }
    }

    const config = loadClientConfig();
    config.mediaLibraryPath = resolvedTargetPath;
    saveClientConfig(config);
    return resolvedTargetPath;
  }

  return {
    loadClientConfig,
    saveClientConfig,
    loadLastKnownServer,
    saveLastKnownServer,
    updateClientAutoStartConfig,
    resolveMediaLibraryPath,
    migrateMediaLibraryPath,
  };
}

module.exports = {
  parseManualServerEndpoint,
  parseServerEndpointList,
  normalizeManualServerConfig,
  resolveFixedServerConfigFromEnv,
  resolveConfiguredServerEndpoints,
  resolveStableMachineId,
  createConfigStore,
};
