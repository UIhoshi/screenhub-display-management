const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const dgram = require('dgram');
const os = require('os');
const { pipeline } = require('stream/promises');
const { execFile } = require('child_process');
const { app } = require('electron');
const express = require('express');
const cors = require('cors');
const multer = require('multer');
const WebSocket = require('ws');
const log = require('electron-log');
const networkUtils = require('./utils/network');
const {
  SESSION_COOKIE_NAME,
  createSessionToken,
  isAllowedCorsOrigin,
  isLoopbackRequest,
} = require('./utils/auth');
const createAssetCatalog = require('./services/asset-catalog');
const createDiagnosticsService = require('./services/diagnostics');
const createSmbPusher = require('./services/smb-pusher');
const { createDeviceRegistry } = require('./services/device-registry');
const { createSchedulerService } = require('./services/scheduler');
const registerSystemRoutes = require('./routes/system');
const registerAssetRoutes = require('./routes/assets');
const registerPlaylistRoutes = require('./routes/playlist');
const registerDeviceRoutes = require('./routes/devices');
const registerWebSocketGateway = require('./ws-gateway');
const registerUdpDiscovery = require('./udp-discovery');

const HTTP_PORT = Number(process.env.AD_SERVER_HTTP_PORT || 3000);
const WS_PORT = Number(process.env.AD_SERVER_WS_PORT || 3001);
const UDP_PORT = Number(process.env.AD_SERVER_UDP_PORT || 8888);
const STORAGE_ROOT = process.env.AD_STORAGE_DIR
  ? path.resolve(process.env.AD_STORAGE_DIR)
  : app.isPackaged
    ? path.join(app.getPath('userData'), 'storage')
    : path.join(__dirname, '../../storage');
const MEDIA_ROOT = path.join(STORAGE_ROOT, 'media');
const INSTALLERS_ROOT = path.join(STORAGE_ROOT, 'installers');
const RELEASES_ROOT = path.join(STORAGE_ROOT, 'releases', 'client');
const SCREENSHOTS_ROOT = path.join(STORAGE_ROOT, 'screenshots');
const PLAYLIST_PATH = path.join(STORAGE_ROOT, 'playlist.json');
const DEVICE_PLAYLISTS_PATH = path.join(STORAGE_ROOT, 'device-playlists.json');
const APPROVED_DEVICES_PATH = path.join(STORAGE_ROOT, 'approved-devices.json');
const DEVICE_SETTINGS_PATH = path.join(STORAGE_ROOT, 'device-settings.json');
const DEVICE_REGISTRY_PATH = path.join(STORAGE_ROOT, 'devices-registry.json');
const SCHEDULES_PATH = path.join(STORAGE_ROOT, 'schedules.json');
const ADMIN_UI_INDEX_PATH = path.join(__dirname, '../admin-ui/index.html');
const IMAGE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp', '.svg']);
const VIDEO_EXTENSIONS = new Set(['.mp4', '.webm', '.mov', '.m4v']);
const TEXT_EXTENSIONS = new Set(['.txt', '.html', '.htm']);
const CLIENT_PUSH_SHARE_NAME = process.env.AD_CLIENT_PUSH_SHARE_NAME || 'screen';
const CLIENT_PUSH_SUBDIR = process.env.AD_CLIENT_PUSH_SUBDIR || path.join('client', 'media-staging');
const REMOTE_START_TASK_NAME = process.env.AD_REMOTE_START_TASK_NAME || 'AdvertisingScreenClient';
const DIAGNOSTICS_ROOT = path.join(STORAGE_ROOT, 'diagnostics');
const DIAGNOSTIC_EXPORT_RETENTION_COUNT = Number(process.env.AD_DIAGNOSTIC_EXPORT_RETENTION_COUNT || 10);
const AUTO_INSTALL_COMPONENTS = [
  {
    softwareName: 'VLC',
    installerHints: ['vlc'],
  },
];

function getRequiredEnv(name) {
  const value = String(process.env[name] || '').trim();
  if (!value || /^REPLACE_/i.test(value) || /^CHANGE_ME/i.test(value)) {
    throw new Error(`${name} must be configured before starting the server`);
  }
  return value;
}

class AdServer {
  constructor(options = {}) {
    this.app = express();
    this.httpServer = http.createServer(this.app);
    this.wss = new WebSocket.Server({ port: WS_PORT });
    this.udpSocket = dgram.createSocket('udp4');
    this.clients = new Map();
    this.adminClients = new Set();
    this.discoveredDevices = new Map();
    this.approvedDevices = new Set();
    this.pairingKey = getRequiredEnv('AD_PAIRING_KEY');
    this.adminToken = getRequiredEnv('AD_ADMIN_TOKEN');
    this.remoteStartUser = String(process.env.AD_REMOTE_START_USER || '').trim();
    this.remoteStartPassword = String(process.env.AD_REMOTE_START_PASSWORD || '').trim();
    this.assetUpload = multer({ dest: path.join(STORAGE_ROOT, '_uploads_assets') });
    this.installerUpload = multer({ dest: path.join(STORAGE_ROOT, '_uploads_installers') });
    this.stopWebSocketGateway = null;
    this.stopUdpDiscovery = null;
    this.scheduleTimer = null;
    this.deviceScheduleStates = new Map();
    this.logDir = options.logDir || process.env.AD_ACTIVE_SERVER_LOG_DIR || null;
    this.lastDiagnosticsWriteAt = 0;
    this.latestDiagnosticsExport = null;
    this.assetHashCache = new Map();
    this.deviceRegistry = createDeviceRegistry({ registryPath: DEVICE_REGISTRY_PATH });
    this.schedulerService = createSchedulerService({ schedulesPath: SCHEDULES_PATH });
    this.assetCatalog = createAssetCatalog({
      mediaRoot: MEDIA_ROOT,
      imageExtensions: IMAGE_EXTENSIONS,
      videoExtensions: VIDEO_EXTENSIONS,
      textExtensions: TEXT_EXTENSIONS,
      assetHashCache: this.assetHashCache,
      createAbsoluteUrl: (machineId, basePath, fileName) => this.createAbsoluteUrl(machineId, basePath, fileName),
    });
    this.diagnosticsService = createDiagnosticsService(this, {
      diagnosticsRoot: DIAGNOSTICS_ROOT,
      storageRoot: STORAGE_ROOT,
      retentionCount: DIAGNOSTIC_EXPORT_RETENTION_COUNT,
      ports: { http: HTTP_PORT, ws: WS_PORT, udp: UDP_PORT },
      paths: {
        playlistPath: PLAYLIST_PATH,
        approvedDevicesPath: APPROVED_DEVICES_PATH,
        deviceSettingsPath: DEVICE_SETTINGS_PATH,
        devicePlaylistsPath: DEVICE_PLAYLISTS_PATH,
      },
    });
    this.smbPusher = createSmbPusher(this, {
      mediaRoot: MEDIA_ROOT,
      clientPushShareName: CLIENT_PUSH_SHARE_NAME,
      clientPushSubdir: CLIENT_PUSH_SUBDIR,
      remoteStartTaskName: REMOTE_START_TASK_NAME,
    });

    this.ensureStorage();
    this.initExpress();
    this.initWebSocket();
    this.initUDP();
  }

  createTraceId(prefix = 'trace') {
    return `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
  }

  summarizePlaylistForLog(machineId, payload = {}) {
    const items = Array.isArray(payload.items) ? payload.items : [];
    return {
      machineId: machineId || null,
      syncId: payload.syncId || null,
      mode: payload.mode || 'loop',
      itemCount: items.length,
      items: items.slice(0, 10).map((item) => ({
        type: item?.type || null,
        path: item?.path || item?.fileName || null,
        fileName: item?.fileName || null,
        durationMs: typeof item?.durationMs === 'number' ? item.durationMs : null,
        folderPlayMode: item?.folderPlayMode || null,
      })),
    };
  }

  logEvent(event, details = {}, level = 'info') {
    const logger = typeof log[level] === 'function' ? log[level].bind(log) : log.info.bind(log);
    logger(event, {
      service: 'server',
      event,
      ...details,
    });
  }

  buildDiagnosticsSnapshot(machineId = null) {
    return this.diagnosticsService.buildDiagnosticsSnapshot(machineId);
  }

  writeDiagnosticsSnapshot(reason = 'manual', force = false, machineId = null) {
    return this.diagnosticsService.writeDiagnosticsSnapshot(reason, force, machineId);
  }

  pruneDiagnosticExports() {
    return this.diagnosticsService.pruneDiagnosticExports();
  }

  async exportDiagnosticsPackage(machineId = null) {
    return this.diagnosticsService.exportDiagnosticsPackage(machineId);
  }

  async openLatestDiagnosticsExportFolder() {
    return this.diagnosticsService.openLatestDiagnosticsExportFolder();
  }

  ensureStorage() {
    fs.mkdirSync(MEDIA_ROOT, { recursive: true });
    fs.mkdirSync(INSTALLERS_ROOT, { recursive: true });
    fs.mkdirSync(RELEASES_ROOT, { recursive: true });
    fs.mkdirSync(SCREENSHOTS_ROOT, { recursive: true });
    fs.mkdirSync(DIAGNOSTICS_ROOT, { recursive: true });
    fs.mkdirSync(path.join(STORAGE_ROOT, '_uploads_assets'), { recursive: true });
    fs.mkdirSync(path.join(STORAGE_ROOT, '_uploads_installers'), { recursive: true });
    if (!fs.existsSync(PLAYLIST_PATH)) {
      fs.writeFileSync(
        PLAYLIST_PATH,
        JSON.stringify(
          {
            updatedAt: new Date().toISOString(),
            mode: 'loop',
            items: [
              { type: 'image', path: 'brand-panel.svg', durationMs: 6000 },
              { type: 'image', path: 'ops-panel.svg', durationMs: 6000 },
            ],
          },
          null,
          2
        )
      );
    }

    if (!fs.existsSync(DEVICE_PLAYLISTS_PATH)) {
      fs.writeFileSync(DEVICE_PLAYLISTS_PATH, JSON.stringify({}, null, 2));
    }
    if (!fs.existsSync(APPROVED_DEVICES_PATH)) {
      fs.writeFileSync(APPROVED_DEVICES_PATH, JSON.stringify([], null, 2));
    }
    if (!fs.existsSync(DEVICE_SETTINGS_PATH)) {
      fs.writeFileSync(DEVICE_SETTINGS_PATH, JSON.stringify({}, null, 2));
    }
    this.approvedDevices = new Set(this.loadApprovedDevices());
    this.discoveredDevices = this.deviceRegistry.loadInitialDevices(this.approvedDevices);
  }

  loadApprovedDevices() {
    try {
      const payload = JSON.parse(fs.readFileSync(APPROVED_DEVICES_PATH, 'utf8'));
      return Array.isArray(payload) ? payload.filter(Boolean) : [];
    } catch (_error) {
      return [];
    }
  }

  saveApprovedDevices() {
    fs.writeFileSync(APPROVED_DEVICES_PATH, JSON.stringify(Array.from(this.approvedDevices).sort(), null, 2));
  }

  loadDeviceSettings() {
    try {
      return JSON.parse(fs.readFileSync(DEVICE_SETTINGS_PATH, 'utf8')) || {};
    } catch (_error) {
      return {};
    }
  }

  saveDeviceSettings(payload) {
    fs.writeFileSync(DEVICE_SETTINGS_PATH, JSON.stringify(payload, null, 2));
  }

  getDeviceSettings(machineId) {
    return this.loadDeviceSettings()[machineId] || {};
  }

  updateDeviceSettings(machineId, patch) {
    const settings = this.loadDeviceSettings();
    settings[machineId] = {
      ...(settings[machineId] || {}),
      ...patch,
      updatedAt: new Date().toISOString(),
    };
    this.saveDeviceSettings(settings);
    return settings[machineId];
  }

  deleteDeviceSettings(machineId) {
    const settings = this.loadDeviceSettings();
    if (settings[machineId]) {
      delete settings[machineId];
      this.saveDeviceSettings(settings);
    }
  }

  initExpress() {
    this.app.set('etag', false);
    this.app.use((req, res, next) => {
      const origin = req.get('origin');
      if (origin && !isAllowedCorsOrigin(origin, req.get('host'), HTTP_PORT)) {
        res.status(403).json({ success: false, error: 'Origin not allowed' });
        return;
      }
      cors({
        origin: (reqOrigin, callback) => callback(null, isAllowedCorsOrigin(reqOrigin, req.get('host'), HTTP_PORT)),
        credentials: true,
      })(req, res, next);
    });
    this.app.use((_req, res, next) => {
      res.setHeader('X-Frame-Options', 'DENY');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Referrer-Policy', 'no-referrer');
      next();
    });
    this.app.use(express.json({ limit: '1mb' }));
    this.app.use('/api', (req, res, next) => {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
      res.setHeader('Surrogate-Control', 'no-store');
      next();
    });
    this.app.use((req, res, next) => {
      const startedAt = Date.now();
      res.on('finish', () => {
        if (!req.path.startsWith('/api')) {
          return;
        }
        log.info('API request completed', {
          method: req.method,
          path: req.originalUrl,
          statusCode: res.statusCode,
          durationMs: Date.now() - startedAt,
        });
      });
      next();
    });
    this.app.get(['/', '/index.html'], (req, res) => {
      try {
        const html = fs.readFileSync(ADMIN_UI_INDEX_PATH, 'utf8');
        const loopback = isLoopbackRequest(req);
        if (loopback) {
          res.cookie(SESSION_COOKIE_NAME, createSessionToken(this.adminToken), {
            httpOnly: true,
            sameSite: 'strict',
            path: '/',
          });
        }
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.setHeader('Pragma', 'no-cache');
        res.setHeader('Expires', '0');
        res.setHeader('Surrogate-Control', 'no-store');
        const injectedToken = loopback ? JSON.stringify(this.adminToken) : 'null';
        res.type('html').send(html.replace(/__AD_ADMIN_TOKEN_JSON__/g, injectedToken));
      } catch (error) {
        res.status(500).send(error.message);
      }
    });
    this.app.use(
      express.static(path.join(__dirname, '../admin-ui'), {
        index: false,
        etag: false,
        lastModified: false,
        setHeaders: (res) => {
          res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
          res.setHeader('Pragma', 'no-cache');
          res.setHeader('Expires', '0');
          res.setHeader('Surrogate-Control', 'no-store');
        },
      })
    );
    this.app.use('/media', express.static(MEDIA_ROOT));
    this.app.use('/installers', express.static(INSTALLERS_ROOT));
    this.app.use('/releases/client', express.static(RELEASES_ROOT));
    this.app.use('/screenshots', express.static(SCREENSHOTS_ROOT));
    registerSystemRoutes(this, {
      app: this.app,
      httpPort: HTTP_PORT,
      wsPort: WS_PORT,
      udpPort: UDP_PORT,
    });
    registerAssetRoutes(this, {
      app: this.app,
      mediaRoot: MEDIA_ROOT,
    });
    registerPlaylistRoutes(this, { app: this.app });
    registerDeviceRoutes(this, {
      app: this.app,
      installersRoot: INSTALLERS_ROOT,
    });
  }

  initWebSocket() {
    this.stopWebSocketGateway = registerWebSocketGateway(this);
  }

  initUDP() {
    this.stopUdpDiscovery = registerUdpDiscovery(this, {
      httpPort: HTTP_PORT,
      wsPort: WS_PORT,
      udpPort: UDP_PORT,
    });
  }

  createFingerprint(machineId) {
    return crypto.createHash('sha256').update(`${machineId}:${this.pairingKey}`).digest('hex');
  }

  generatePairingCode() {
    return String(Math.floor(100000 + Math.random() * 900000));
  }

  createFileHash(filePath) {
    return this.assetCatalog.createFileHash(filePath);
  }

  createMd5Hash(filePath) {
    return this.assetCatalog.createMd5Hash(filePath);
  }

  createHashFromFile(filePath, algorithm) {
    return this.assetCatalog.createHashFromFile(filePath, algorithm);
  }

  getMediaType(fileName) {
    return this.assetCatalog.getMediaType(fileName);
  }

  sanitizeAssetSegment(segment, fallback = 'item') {
    return this.assetCatalog.sanitizeAssetSegment(segment, fallback);
  }

  normalizeAssetDirectory(relativePath) {
    return this.assetCatalog.normalizeAssetDirectory(relativePath);
  }

  normalizeAssetRelativePath(relativePath) {
    return this.assetCatalog.normalizeAssetRelativePath(relativePath);
  }

  buildUniqueAssetPath(directorySegments, fileName) {
    return this.assetCatalog.buildUniqueAssetPath(directorySegments, fileName);
  }

  buildAssetStoragePath(originalName, relativePath, baseDir = '') {
    return this.assetCatalog.buildAssetStoragePath(originalName, relativePath, baseDir);
  }

  normalizeDurationMs(value, mediaType) {
    return this.assetCatalog.normalizeDurationMs(value, mediaType);
  }

  getServerIpForMachine(machineId) {
    const device = machineId ? this.discoveredDevices.get(machineId) : null;
    return (device && device.serverIp) || this.getPreferredServerIp();
  }

  getLocalIPv4Addresses() {
    return networkUtils.getLocalIPv4Addresses();
  }

  isPrivateLanIp(address) {
    return networkUtils.isPrivateLanIp(address);
  }

  getPreferredServerIp() {
    return networkUtils.getPreferredServerIp();
  }

  getIpv4PrefixScore(left, right) {
    return networkUtils.getIpv4PrefixScore(left, right);
  }

  resolveServerIpForClient(clientIp) {
    return networkUtils.resolveServerIpForClient(clientIp);
  }

  createAbsoluteUrl(machineId, basePath, fileName) {
    const encodedPath = String(fileName || '')
      .split('/')
      .map((segment) => encodeURIComponent(segment))
      .join('/');
    return `http://${this.getServerIpForMachine(machineId)}:${HTTP_PORT}${basePath}/${encodedPath}`;
  }

  remoteStartClient(machineId) {
    return this.smbPusher.remoteStartClient(machineId);
  }

  getClientPushRoot(machineId) {
    return this.smbPusher.getClientPushRoot(machineId);
  }

  getClientPushTargetPath(machineId, fileName) {
    return this.smbPusher.getClientPushTargetPath(machineId, fileName);
  }

  getClientControlRoot(machineId) {
    return this.smbPusher.getClientControlRoot(machineId);
  }

  getClientRemoteStartTriggerPath(machineId) {
    return this.smbPusher.getClientRemoteStartTriggerPath(machineId);
  }

  getClientPushMetaPath(machineId, fileName) {
    return this.smbPusher.getClientPushMetaPath(machineId, fileName);
  }

  readClientPushMeta(machineId, fileName) {
    return this.smbPusher.readClientPushMeta(machineId, fileName);
  }

  writeClientPushMeta(machineId, fileName, payload) {
    return this.smbPusher.writeClientPushMeta(machineId, fileName, payload);
  }

  async copyAssetToClient(machineId, fileName, expectedSha256 = null) {
    return this.smbPusher.copyAssetToClient(machineId, fileName, expectedSha256);
  }

  async pushPlaylistAssetsToDevice(machineId, playlist) {
    return this.smbPusher.pushPlaylistAssetsToDevice(machineId, playlist);
  }

  describeAssetFile(fileName, machineId = null) {
    return this.assetCatalog.describeAssetFile(fileName, machineId);
  }

  persistScreenshot(machineId, dataUrl) {
    const match = /^data:image\/png;base64,(.+)$/.exec(dataUrl || '');
    if (!match) {
      throw new Error('Invalid screenshot payload');
    }

    const fileName = `${machineId}.png`;
    const filePath = path.join(SCREENSHOTS_ROOT, fileName);
    fs.writeFileSync(filePath, Buffer.from(match[1], 'base64'));
    return `http://${this.getPreferredServerIp()}:${HTTP_PORT}/screenshots/${encodeURIComponent(fileName)}`;
  }

  getInstallerCatalog(machineId = null) {
    const files = fs
      .readdirSync(INSTALLERS_ROOT, { withFileTypes: true })
      .filter((entry) => entry.isFile() && path.extname(entry.name).toLowerCase() === '.msi')
      .map((entry) => {
        const filePath = path.join(INSTALLERS_ROOT, entry.name);
        const stats = fs.statSync(filePath);
        return {
          fileName: entry.name,
          productName: path.basename(entry.name, path.extname(entry.name)),
          size: stats.size,
          src: this.createAbsoluteUrl(machineId, '/installers', entry.name),
          md5: this.createMd5Hash(filePath),
          sha256: this.createFileHash(filePath),
        };
      });

    return files;
  }

  getLatestClientRelease(machineId = null) {
    const releases = fs
      .readdirSync(RELEASES_ROOT, { withFileTypes: true })
      .filter((entry) => entry.isFile() && ['.exe', '.msi'].includes(path.extname(entry.name).toLowerCase()))
      .map((entry) => {
        const filePath = path.join(RELEASES_ROOT, entry.name);
        const stats = fs.statSync(filePath);
        const extension = path.extname(entry.name).toLowerCase();
        return {
          fileName: entry.name,
          version: path.basename(entry.name, extension),
          size: stats.size,
          src: this.createAbsoluteUrl(machineId, '/releases/client', entry.name),
          md5: this.createMd5Hash(filePath),
          sha256: this.createFileHash(filePath),
          kind: extension === '.msi' ? 'msi' : 'exe',
          silentArgs: extension === '.msi' ? ['/quiet', '/qn', '/norestart'] : ['/S'],
        };
      })
      .sort((left, right) => right.version.localeCompare(left.version, undefined, { numeric: true, sensitivity: 'base' }));

    return releases[0] || null;
  }

  getAssetCatalog(relativeDir = '') {
    return this.assetCatalog.getAssetCatalog(relativeDir);
  }

  getAssetDirectory(relativeDir = '') {
    return this.assetCatalog.getAssetDirectory(relativeDir);
  }

  normalizePlaylistDocument(payload, machineId) {
    const allowedModes = new Set(['loop', 'sequence', 'single', 'random']);
    const allowedFolderModes = new Set(['sequence', 'random']);
    const items = Array.isArray(payload.items) ? payload.items : [];
    const normalizedItems = items.map((item) => {
      if (typeof item.path === 'string') {
        const folderPath = this.normalizeAssetDirectory(item.path);
        const absoluteFolderPath = path.join(MEDIA_ROOT, folderPath);
        if (
          item.type === 'folder' ||
          (folderPath && fs.existsSync(absoluteFolderPath) && fs.statSync(absoluteFolderPath).isDirectory())
        ) {
          const durationMs = this.normalizeDurationMs(item.durationMs, 'image');
          return {
            type: 'folder',
            path: folderPath,
            folderPlayMode: allowedFolderModes.has(String(item.folderPlayMode || '').toLowerCase()) ? String(item.folderPlayMode).toLowerCase() : 'sequence',
            ...(typeof durationMs === 'number' ? { durationMs } : {}),
          };
        }

        const fileName = this.normalizeAssetRelativePath(item.path);
        const filePath = path.join(MEDIA_ROOT, fileName);
        if (!fs.existsSync(filePath)) {
          throw new Error(`Unknown asset: ${fileName}`);
        }
        const mediaType = item.type || this.getMediaType(fileName);
        const durationMs = this.normalizeDurationMs(item.durationMs, mediaType);
        return {
          type: mediaType,
          path: fileName,
          ...(typeof durationMs === 'number' ? { durationMs } : {}),
        };
      }

      if (typeof item.src === 'string') {
        return item;
      }

      throw new Error('Each playlist item must include path or src');
    });

    return {
      updatedAt: new Date().toISOString(),
      machineId,
      mode: allowedModes.has(String(payload.mode).toLowerCase()) ? String(payload.mode).toLowerCase() : 'loop',
      items: normalizedItems,
    };
  }

  normalizePlaylistItem(item, machineId = null) {
    if (typeof item.src === 'string') {
      return machineId
        ? {
            ...item,
            pushedRelativePath: item.pushedRelativePath || item.fileName || item.path || null,
            pushMode: item.pushMode || 'server-copy',
          }
        : item;
    }

    if (item.type === 'folder') {
      const folderPath = this.normalizeAssetDirectory(item.path || '');
      const absoluteFolderPath = path.join(MEDIA_ROOT, folderPath);
      if (!fs.existsSync(absoluteFolderPath) || !fs.statSync(absoluteFolderPath).isDirectory()) {
        throw new Error(`Folder not found: ${folderPath}`);
      }
      return {
        type: 'folder',
        path: folderPath,
        folderPlayMode: String(item.folderPlayMode || 'sequence').toLowerCase() === 'random' ? 'random' : 'sequence',
        ...(typeof item.durationMs === 'number' ? { durationMs: item.durationMs } : {}),
      };
    }

    const fileName = this.normalizeAssetRelativePath(item.path || '');
    const filePath = path.join(MEDIA_ROOT, fileName);
    if (!fs.existsSync(filePath)) {
      throw new Error(`Media file not found: ${fileName}`);
    }
    const stats = fs.statSync(filePath);
    const mediaType = item.type || this.getMediaType(fileName);
    const durationMs = this.normalizeDurationMs(item.durationMs, mediaType);

    return {
      type: mediaType,
      ...(typeof durationMs === 'number' ? { durationMs } : {}),
      fileName,
      size: stats.size,
      src: this.createAbsoluteUrl(machineId, '/media', fileName),
      md5: this.createMd5Hash(filePath),
      sha256: this.createFileHash(filePath),
      ...(machineId ? { pushedRelativePath: fileName, pushMode: 'server-copy' } : {}),
    };
  }

  loadDevicePlaylists() {
    return JSON.parse(fs.readFileSync(DEVICE_PLAYLISTS_PATH, 'utf8'));
  }

  saveDevicePlaylists(payload) {
    fs.writeFileSync(DEVICE_PLAYLISTS_PATH, JSON.stringify(payload, null, 2));
  }

  getResolvedPlaylist(machineId) {
    const device = machineId ? this.discoveredDevices.get(machineId) || { machineId } : null;
    const activeRule = device ? this.schedulerService.evaluateForDevice(device) : null;
    if (activeRule) {
      if (activeRule.action === 'standby') {
        return {
          machineId: machineId || null,
          updatedAt: activeRule.updatedAt || new Date().toISOString(),
          mode: 'loop',
          items: [],
          scheduleStandby: true,
          scheduleId: activeRule.id,
          scheduleName: activeRule.name,
        };
      }
      if (Array.isArray(activeRule.items) && activeRule.items.length) {
        return {
          machineId: machineId || null,
          updatedAt: activeRule.updatedAt || new Date().toISOString(),
          mode: activeRule.mode || 'loop',
          items: activeRule.items.map((item) => this.normalizePlaylistItem(item, machineId)),
          scheduleId: activeRule.id,
          scheduleName: activeRule.name,
        };
      }
    }

    const globalPlaylist = JSON.parse(fs.readFileSync(PLAYLIST_PATH, 'utf8'));
    const devicePlaylists = this.loadDevicePlaylists();
    const selected = machineId && devicePlaylists[machineId] ? devicePlaylists[machineId] : globalPlaylist;

    return {
      machineId: machineId || null,
      updatedAt: selected.updatedAt || new Date().toISOString(),
      mode: selected.mode || 'loop',
      items: (selected.items || []).map((item) => this.normalizePlaylistItem(item, machineId)),
    };
  }

  reconcileSchedulesForConnectedClients() {
    for (const [machineId, ws] of this.clients.entries()) {
      if (!this.approvedDevices.has(machineId) || !ws || ws.readyState !== WebSocket.OPEN) {
        continue;
      }
      const device = this.discoveredDevices.get(machineId) || { machineId };
      const activeRule = this.schedulerService.evaluateForDevice(device);
      const nextScheduleId = activeRule ? activeRule.id : null;
      const prevScheduleId = this.deviceScheduleStates.get(machineId) || null;
      if (nextScheduleId !== prevScheduleId) {
        this.deviceScheduleStates.set(machineId, nextScheduleId);
        const resolved = this.getResolvedPlaylist(machineId);
        this.sendCommand(ws, 'SET_PLAYLIST', { ...resolved, applyStrategy: 'immediate' });
      }
    }
  }

  matchInstallerForSoftware(softwareName, machineId) {
    const component = AUTO_INSTALL_COMPONENTS.find((item) => item.softwareName.toLowerCase() === String(softwareName || '').toLowerCase());
    if (!component) {
      return null;
    }

    return this.getInstallerCatalog(machineId).find((installer) => {
      const haystack = `${installer.fileName} ${installer.productName}`.toLowerCase();
      return component.installerHints.some((hint) => haystack.includes(hint));
    }) || null;
  }

  handleEnvironmentReport(machineId, report) {
    if (!report || !report.softwareName) {
      return;
    }

    const softwareName = String(report.softwareName);
    if (report.installed) {
      return;
    }

    const device = this.discoveredDevices.get(machineId) || {};
    if (device.autoInstallTarget === softwareName && device.installStatus && ['downloading', 'installing'].includes(device.installStatus)) {
      return;
    }

    const installer = this.matchInstallerForSoftware(softwareName, machineId);
    if (!installer) {
      return;
    }

    const ws = this.clients.get(machineId);
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      return;
    }

    this.updateDevice(machineId, {
      autoInstallTarget: softwareName,
      installStatus: 'queued',
      installMessage: `Auto install queued for ${softwareName}`,
      installUpdatedAt: new Date().toISOString(),
    });
    this.sendCommand(ws, 'INSTALL_PACKAGE', installer);
  }

  savePlaylist(payload) {
    fs.writeFileSync(PLAYLIST_PATH, JSON.stringify(payload, null, 2));
  }

  async saveAndDispatchPlaylist(machineId, payload) {
    const syncId = payload?.syncId || this.createTraceId('playlist');
    const normalized = {
      ...this.normalizePlaylistDocument(payload, machineId || null),
      syncId,
    };
    this.logEvent('playlist_save_requested', {
      category: 'playlist',
      ...this.summarizePlaylistForLog(machineId, normalized),
    });

    if (machineId) {
      const overrides = this.loadDevicePlaylists();
      overrides[machineId] = normalized;
      this.saveDevicePlaylists(overrides);
    } else {
      this.savePlaylist(normalized);
    }

    let resolved = this.getResolvedPlaylist(machineId);
    if (machineId) {
      try {
        resolved = await this.pushPlaylistAssetsToDevice(machineId, resolved);
      } catch (error) {
        this.logEvent('playlist_asset_push_fallback_http', {
          category: 'playlist',
          machineId,
          syncId: normalized.syncId,
          error: error?.message || String(error),
        }, 'warn');
      }
      const ws = this.clients.get(machineId);
      if (ws && ws.readyState === WebSocket.OPEN) {
        this.sendCommand(ws, 'SET_PLAYLIST', { ...resolved, applyStrategy: 'immediate' });
      }
      this.logEvent('playlist_dispatch_completed', {
        category: 'playlist',
        ...this.summarizePlaylistForLog(machineId, resolved),
        target: 'single-device',
      });
      return resolved;
    }

    this.broadcastCommand('SET_PLAYLIST', resolved);
    this.logEvent('playlist_dispatch_completed', {
      category: 'playlist',
      ...this.summarizePlaylistForLog(machineId, resolved),
      target: 'broadcast',
      approvedClientCount: Array.from(this.clients.keys()).filter((clientMachineId) => this.approvedDevices.has(clientMachineId)).length,
    });
    return resolved;
  }

  removeAssetReferences(fileName) {
    const normalizedFileName = this.normalizeAssetRelativePath(fileName);
    const scrub = (document) => ({
      ...document,
      items: (document.items || []).filter((item) => this.normalizeAssetRelativePath(item.path || '') !== normalizedFileName),
      updatedAt: new Date().toISOString(),
    });

    const globalPlaylist = JSON.parse(fs.readFileSync(PLAYLIST_PATH, 'utf8'));
    this.savePlaylist(scrub(globalPlaylist));

    const overrides = this.loadDevicePlaylists();
    for (const [machineId, playlist] of Object.entries(overrides)) {
      overrides[machineId] = scrub(playlist);
      const ws = this.clients.get(machineId);
      if (ws && ws.readyState === WebSocket.OPEN) {
        this.sendCommand(ws, 'SET_PLAYLIST', {
          ...this.getResolvedPlaylist(machineId),
          applyStrategy: 'immediate',
        });
      }
    }
    this.saveDevicePlaylists(overrides);

    this.broadcastCommand('SET_PLAYLIST', {
      ...this.getResolvedPlaylist(),
      applyStrategy: 'immediate',
    });
  }

  updateDevice(machineId, patch) {
    const previous = this.discoveredDevices.get(machineId) || { machineId };
    this.discoveredDevices.set(machineId, { ...previous, ...patch });
    this.deviceRegistry.saveDevices(this.discoveredDevices);
    this.writeDiagnosticsSnapshot('device-update');
  }

  setDeviceGroups(machineId, groups) {
    const updated = this.deviceRegistry.setDeviceGroups(this.discoveredDevices, machineId, groups);
    if (updated) {
      this.broadcastToAdmin({
        type: 'DEVICE_PATCH',
        machineId,
        patch: { groups: updated.groups },
      });
    }
    return updated;
  }

  revokeClientSession(machineId, reason = 'revoked') {
    const ws = this.clients.get(machineId);
    if (!ws) {
      return;
    }

    try {
      ws.__adRevoked = reason;
      ws.close(4001, reason);
    } catch (error) {
      this.logEvent('ws_revoke_close_failed', {
        category: 'ws',
        machineId,
        reason,
        message: error.message,
      }, 'warn');
      try {
        ws.terminate();
      } catch (terminateError) {
        this.logEvent('ws_revoke_terminate_failed', {
          category: 'ws',
          machineId,
          reason,
          message: terminateError.message,
        }, 'warn');
      }
    } finally {
      this.clients.delete(machineId);
    }
  }

  broadcastToAdmin(payload) {
    const serialized = JSON.stringify(payload);
    for (const ws of this.adminClients) {
      if (!ws || ws.readyState !== WebSocket.OPEN) {
        continue;
      }
      try {
        ws.send(serialized);
      } catch (error) {
        log.warn('Failed to broadcast payload to admin client', {
          message: error.message,
          type: payload?.type || null,
        });
      }
    }
  }

  sendCommand(ws, command, data) {
    const commandId = this.createTraceId('cmd');
    const targetMachineId = Array.from(this.clients.entries()).find(([, candidate]) => candidate === ws)?.[0] || null;
    this.logEvent('command_sent', {
      category: 'command',
      commandId,
      command,
      targetMachineId,
      syncId: data?.syncId || null,
      summary: command === 'SET_PLAYLIST'
        ? this.summarizePlaylistForLog(targetMachineId, data || {})
        : {
          machineId: targetMachineId,
          keys: data && typeof data === 'object' ? Object.keys(data) : [],
        },
    });
    ws.send(
      JSON.stringify({
        type: 'COMMAND',
        commandId,
        command,
        data,
      })
    );
  }

  broadcastCommand(command, data) {
    for (const [machineId, ws] of this.clients.entries()) {
      if (!this.approvedDevices.has(machineId) || ws.readyState !== WebSocket.OPEN) {
        continue;
      }
      this.sendCommand(ws, command, data);
    }
  }

  start() {
    this.writeDiagnosticsSnapshot('server-start', true);
    this.httpServer.listen(HTTP_PORT, () => {
      log.info(`Admin UI ready at http://${this.getPreferredServerIp()}:${HTTP_PORT}`);
    });

    this.udpSocket.bind(UDP_PORT, () => {
      try {
        this.udpSocket.setBroadcast(true);
      } catch (error) {
        log.warn('Failed to enable UDP broadcast', error);
      }
      log.info(`UDP discovery listening on 0.0.0.0:${UDP_PORT}`);
    });

    log.info(`WebSocket server listening on 0.0.0.0:${WS_PORT}`);
    this.scheduleTimer = setInterval(() => {
      try {
        this.reconcileSchedulesForConnectedClients();
      } catch (error) {
        log.warn('Schedule reconciliation failed', error);
      }
    }, 30000);
  }

  stop() {
    if (this.scheduleTimer) {
      clearInterval(this.scheduleTimer);
      this.scheduleTimer = null;
    }
    try {
      if (typeof this.stopUdpDiscovery === 'function') {
        this.stopUdpDiscovery();
      }
    } catch (error) {
      log.warn('Failed to stop UDP beacon timer', error);
    }
    for (const ws of this.clients.values()) {
      try {
        ws.close();
      } catch (error) {
        log.warn('Failed to close client socket', error);
      }
    }

    this.clients.clear();
    for (const ws of this.adminClients) {
      try {
        ws.close();
      } catch (error) {
        log.warn('Failed to close admin socket', error);
      }
    }
    this.adminClients.clear();

    try {
      if (typeof this.stopWebSocketGateway === 'function') {
        this.stopWebSocketGateway();
      }
    } catch (error) {
      log.warn('Failed to stop WS heartbeat timer', error);
    }

    try {
      this.wss.close();
    } catch (error) {
      log.warn('Failed to close WS server', error);
    }

    try {
      this.udpSocket.close();
    } catch (error) {
      log.warn('Failed to close UDP server', error);
    }

    try {
      this.httpServer.close();
    } catch (error) {
      log.warn('Failed to close HTTP server', error);
    }
  }
}

module.exports = AdServer;
