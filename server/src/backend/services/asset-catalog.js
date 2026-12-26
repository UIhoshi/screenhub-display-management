const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DEFAULT_IMAGE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp', '.svg']);
const DEFAULT_VIDEO_EXTENSIONS = new Set(['.mp4', '.webm', '.mov', '.m4v']);
const DEFAULT_TEXT_EXTENSIONS = new Set(['.txt', '.html', '.htm']);

/**
 * Create asset catalog & path-sanitization service for media storage.
 */
function createAssetCatalog(options) {
  const {
    mediaRoot,
    imageExtensions = DEFAULT_IMAGE_EXTENSIONS,
    videoExtensions = DEFAULT_VIDEO_EXTENSIONS,
    textExtensions = DEFAULT_TEXT_EXTENSIONS,
    assetHashCache = new Map(),
    createAbsoluteUrl,
  } = options;

  function createHashFromFile(filePath, algorithm) {
    const hash = crypto.createHash(algorithm);
    const fd = fs.openSync(filePath, 'r');
    const buffer = Buffer.allocUnsafe(1024 * 1024);

    try {
      while (true) {
        const bytesRead = fs.readSync(fd, buffer, 0, buffer.length, null);
        if (bytesRead === 0) {
          break;
        }
        hash.update(buffer.subarray(0, bytesRead));
      }
    } finally {
      fs.closeSync(fd);
    }

    return hash.digest('hex');
  }

  function createFileHash(filePath) {
    return createHashFromFile(filePath, 'sha256');
  }

  function createMd5Hash(filePath) {
    return createHashFromFile(filePath, 'md5');
  }

  function getMediaType(fileName) {
    const ext = path.extname(fileName).toLowerCase();
    if (imageExtensions.has(ext)) {
      return 'image';
    }
    if (videoExtensions.has(ext)) {
      return 'video';
    }
    if (textExtensions.has(ext)) {
      return 'text';
    }
    return 'file';
  }

  function sanitizeAssetSegment(segment, fallback = 'item') {
    const raw = String(segment || '').trim();
    if (raw === '.' || raw === '..') {
      return fallback;
    }
    const safeSegment = raw
      .normalize('NFC')
      .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
      .trim()
      .replace(/[. ]+$/g, '');
    if (!safeSegment || safeSegment === '.' || safeSegment === '..') {
      return fallback;
    }
    return safeSegment;
  }

  function normalizeAssetDirectory(relativePath) {
    const parts = String(relativePath || '')
      .split(/[\\/]+/)
      .map((segment) => segment.trim())
      .filter((segment) => Boolean(segment) && segment !== '.' && segment !== '..')
      .map((segment) => sanitizeAssetSegment(segment))
      .filter(Boolean);
    return parts.join('/');
  }

  function normalizeAssetRelativePath(relativePath) {
    const rawParts = String(relativePath || '')
      .split(/[\\/]+/)
      .map((segment) => segment.trim())
      .filter((segment) => Boolean(segment) && segment !== '.' && segment !== '..');
    const parts = rawParts
      .map((segment, index, all) => sanitizeAssetSegment(segment, index === all.length - 1 ? 'asset' : 'folder'))
      .filter(Boolean);
    return parts.join('/');
  }

  function buildUniqueAssetPath(directorySegments, fileName) {
    const safeFileName = sanitizeAssetSegment(fileName, 'asset');
    const ext = path.extname(safeFileName);
    const baseName = path.basename(safeFileName, ext) || 'asset';
    let suffix = 0;

    while (true) {
      const candidateName = suffix === 0 ? safeFileName : `${baseName}-${suffix + 1}${ext}`;
      const relativePath = [...directorySegments, candidateName].filter(Boolean).join('/');
      if (!fs.existsSync(path.join(mediaRoot, relativePath))) {
        return relativePath;
      }
      suffix += 1;
    }
  }

  function buildAssetStoragePath(originalName, relativePath, baseDir = '') {
    const normalizedBaseDir = normalizeAssetDirectory(baseDir);
    const rawRelativePath = String(relativePath || originalName || 'asset');
    const inputSegments = rawRelativePath
      .split(/[\\/]+/)
      .map((segment) => segment.trim())
      .filter((segment) => Boolean(segment) && segment !== '.' && segment !== '..');
    const fallbackFileName = path.basename(originalName || 'asset');
    const rawFileName = inputSegments.pop() || fallbackFileName;
    const directorySegments = inputSegments.map((segment) => sanitizeAssetSegment(segment, 'folder')).filter(Boolean);
    const sanitizedFileName = sanitizeAssetSegment(rawFileName, fallbackFileName || 'asset');
    return buildUniqueAssetPath([normalizedBaseDir, ...directorySegments].filter(Boolean), sanitizedFileName);
  }

  function normalizeDurationMs(value, mediaType) {
    if (mediaType === 'video') {
      return undefined;
    }
    const numericValue = Number(value);
    if (Number.isFinite(numericValue) && numericValue > 0) {
      return Math.round(numericValue);
    }
    return 5000;
  }

  function describeAssetFile(fileName, machineId = null) {
    const filePath = path.join(mediaRoot, fileName);
    const stats = fs.statSync(filePath);
    const cached = assetHashCache.get(filePath);
    let md5;
    let sha256;
    if (cached && cached.size === stats.size && cached.mtimeMs === stats.mtimeMs) {
      ({ md5, sha256 } = cached);
    } else {
      md5 = createMd5Hash(filePath);
      sha256 = createFileHash(filePath);
      assetHashCache.set(filePath, {
        size: stats.size,
        mtimeMs: stats.mtimeMs,
        md5,
        sha256,
      });
    }
    return {
      fileName,
      name: path.basename(fileName),
      directory: path.posix.dirname(fileName) === '.' ? '' : path.posix.dirname(fileName),
      type: getMediaType(fileName),
      size: stats.size,
      src: typeof createAbsoluteUrl === 'function' ? createAbsoluteUrl(machineId, '/media', fileName) : `/media/${fileName}`,
      md5,
      sha256,
    };
  }

  function getAssetCatalog(relativeDir = '') {
    const normalizedDir = normalizeAssetDirectory(relativeDir);
    const sourceDir = path.join(mediaRoot, normalizedDir);
    if (!fs.existsSync(sourceDir)) {
      return [];
    }

    const walk = (directory, nestedRelativeDir = '') => fs
      .readdirSync(directory, { withFileTypes: true })
      .sort((left, right) => left.name.localeCompare(right.name, undefined, { numeric: true, sensitivity: 'base' }))
      .flatMap((entry) => {
        const nextRelativePath = nestedRelativeDir ? `${nestedRelativeDir}/${entry.name}` : entry.name;
        const fullPath = path.join(directory, entry.name);
        if (entry.isDirectory()) {
          return walk(fullPath, nextRelativePath);
        }
        return describeAssetFile(nextRelativePath);
      });

    return walk(sourceDir, normalizedDir);
  }

  function getAssetDirectory(relativeDir = '') {
    const normalizedDir = normalizeAssetDirectory(relativeDir);
    const targetDir = path.join(mediaRoot, normalizedDir);
    if (!fs.existsSync(targetDir)) {
      fs.mkdirSync(targetDir, { recursive: true });
    }

    const entries = fs.readdirSync(targetDir, { withFileTypes: true });
    const directories = entries
      .filter((entry) => entry.isDirectory())
      .map((entry) => ({
        name: entry.name,
        path: [normalizedDir, entry.name].filter(Boolean).join('/'),
      }))
      .sort((left, right) => left.name.localeCompare(right.name, undefined, { sensitivity: 'base' }));
    const files = entries
      .filter((entry) => entry.isFile())
      .map((entry) => describeAssetFile([normalizedDir, entry.name].filter(Boolean).join('/')))
      .sort((left, right) => left.fileName.localeCompare(right.fileName, undefined, { sensitivity: 'base' }));

    const parentDir = normalizedDir.includes('/') ? normalizedDir.split('/').slice(0, -1).join('/') : '';
    return {
      currentDir: normalizedDir,
      parentDir: normalizedDir ? parentDir : null,
      directories,
      files,
    };
  }

  return {
    createHashFromFile,
    createFileHash,
    createMd5Hash,
    getMediaType,
    sanitizeAssetSegment,
    normalizeAssetDirectory,
    normalizeAssetRelativePath,
    buildUniqueAssetPath,
    buildAssetStoragePath,
    normalizeDurationMs,
    describeAssetFile,
    getAssetCatalog,
    getAssetDirectory,
  };
}

module.exports = createAssetCatalog;
