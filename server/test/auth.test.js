const test = require('node:test');
const assert = require('node:assert/strict');
const {
  SESSION_COOKIE_NAME,
  isValidToken,
  isLoopbackIp,
  isLoopbackRequest,
  parseCookies,
  createSessionToken,
  isValidAdminSessionCookie,
  isAuthorizedAdminRequest,
  isAllowedCorsOrigin,
} = require('../src/backend/utils/auth');

test('isValidToken uses constant-time comparison and rejects empty values', () => {
  assert.equal(isValidToken('secret-123', 'secret-123'), true);
  assert.equal(isValidToken(' secret-123 ', 'secret-123'), true);
  assert.equal(isValidToken('secret-124', 'secret-123'), false);
  assert.equal(isValidToken('', 'secret-123'), false);
  assert.equal(isValidToken('secret-123', ''), false);
});

test('isLoopbackIp and isLoopbackRequest recognize loopback addresses only', () => {
  assert.equal(isLoopbackIp('127.0.0.1'), true);
  assert.equal(isLoopbackIp('::ffff:127.0.0.1'), true);
  assert.equal(isLoopbackIp('::1'), true);
  assert.equal(isLoopbackIp('192.168.1.50'), false);

  assert.equal(isLoopbackRequest({ socket: { remoteAddress: '::ffff:127.0.0.1' } }), true);
  assert.equal(isLoopbackRequest({ socket: { remoteAddress: '192.168.1.50' } }), false);
});

test('session cookie helpers validate HMAC-derived session tokens', () => {
  const token = 'super-admin-token';
  const session = createSessionToken(token);
  assert.ok(session.length === 64);

  const cookieHeader = `${SESSION_COOKIE_NAME}=${session}; theme=light`;
  assert.equal(parseCookies(cookieHeader)[SESSION_COOKIE_NAME], session);
  assert.equal(isValidAdminSessionCookie(cookieHeader, token), true);
  assert.equal(isValidAdminSessionCookie(cookieHeader, 'wrong-token'), false);

  assert.equal(isAuthorizedAdminRequest({ headers: { 'x-admin-token': token } }, token), true);
  assert.equal(isAuthorizedAdminRequest({ headers: { cookie: cookieHeader } }, token), true);
  assert.equal(isAuthorizedAdminRequest({ headers: { cookie: `${SESSION_COOKIE_NAME}=bad` } }, token), false);
});

test('isAllowedCorsOrigin allows same-origin and local dev origins while rejecting foreign origins', () => {
  assert.equal(isAllowedCorsOrigin(undefined, '192.168.1.10:3000', 3000), true);
  assert.equal(isAllowedCorsOrigin('http://192.168.1.10:3000', '192.168.1.10:3000', 3000), true);
  assert.equal(isAllowedCorsOrigin('http://localhost:3000', '192.168.1.10:3000', 3000), true);
  assert.equal(isAllowedCorsOrigin('http://127.0.0.1:3000', '192.168.1.10:3000', 3000), true);
  assert.equal(isAllowedCorsOrigin('https://evil.example.com', '192.168.1.10:3000', 3000), false);
  assert.equal(isAllowedCorsOrigin('http://localhost:8080', '192.168.1.10:3000', 3000), false);
});
