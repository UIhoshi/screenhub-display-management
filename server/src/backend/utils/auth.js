const crypto = require('crypto');

const SESSION_COOKIE_NAME = 'ad_admin_session';

function sha256Digest(value) {
  return crypto.createHash('sha256').update(String(value || '')).digest();
}

/**
 * Constant-time token comparison via fixed-length SHA-256 digests.
 */
function isValidToken(provided, expected) {
  const candidate = String(provided || '').trim();
  const target = String(expected || '').trim();
  if (!candidate || !target) {
    return false;
  }
  return crypto.timingSafeEqual(sha256Digest(candidate), sha256Digest(target));
}

function normalizeRemoteIp(rawIp) {
  return String(rawIp || '').trim().replace(/^::ffff:/i, '').toLowerCase();
}

function isLoopbackIp(rawIp) {
  const normalized = normalizeRemoteIp(rawIp);
  return normalized === '127.0.0.1' || normalized === '::1' || normalized === 'localhost';
}

function isLoopbackRequest(req) {
  const socketIp = req?.socket?.remoteAddress || '';
  const reqIp = req?.ip || '';
  return isLoopbackIp(socketIp) || (!socketIp && isLoopbackIp(reqIp));
}

function parseCookies(cookieHeader) {
  const cookies = {};
  const raw = String(cookieHeader || '');
  if (!raw) {
    return cookies;
  }
  for (const part of raw.split(';')) {
    const eqIndex = part.indexOf('=');
    if (eqIndex <= 0) {
      continue;
    }
    const key = part.slice(0, eqIndex).trim();
    const val = part.slice(eqIndex + 1).trim();
    if (!key) {
      continue;
    }
    try {
      cookies[key] = decodeURIComponent(val);
    } catch (_error) {
      cookies[key] = val;
    }
  }
  return cookies;
}

function createSessionToken(adminToken) {
  const secret = String(adminToken || '').trim();
  if (!secret) {
    return '';
  }
  return crypto.createHmac('sha256', secret).update('screenhub-admin-session-v1').digest('hex');
}

function isValidAdminSessionCookie(cookieHeader, adminToken) {
  const cookies = parseCookies(cookieHeader);
  const expected = createSessionToken(adminToken);
  return isValidToken(cookies[SESSION_COOKIE_NAME], expected);
}

function isAuthorizedAdminRequest(req, adminToken) {
  const headerToken = typeof req?.get === 'function'
    ? req.get('x-admin-token')
    : req?.headers?.['x-admin-token'];
  if (isValidToken(headerToken, adminToken)) {
    return true;
  }
  const cookieHeader = typeof req?.get === 'function'
    ? req.get('cookie')
    : req?.headers?.cookie;
  return isValidAdminSessionCookie(cookieHeader, adminToken);
}

function isAllowedCorsOrigin(origin, hostHeader, httpPort) {
  if (!origin) {
    return true;
  }
  let parsed;
  try {
    parsed = new URL(String(origin));
  } catch (_error) {
    return false;
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    return false;
  }
  const normalizedHostHeader = String(hostHeader || '').trim().toLowerCase();
  if (normalizedHostHeader && parsed.host.toLowerCase() === normalizedHostHeader) {
    return true;
  }
  const port = String(httpPort || 3000);
  const hostname = parsed.hostname.toLowerCase();
  const originPort = parsed.port || (parsed.protocol === 'https:' ? '443' : '80');
  return (hostname === 'localhost' || hostname === '127.0.0.1') && originPort === port;
}

module.exports = {
  SESSION_COOKIE_NAME,
  isValidToken,
  normalizeRemoteIp,
  isLoopbackIp,
  isLoopbackRequest,
  parseCookies,
  createSessionToken,
  isValidAdminSessionCookie,
  isAuthorizedAdminRequest,
  isAllowedCorsOrigin,
};
