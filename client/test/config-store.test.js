const test = require('node:test');
const assert = require('node:assert/strict');
const {
  parseManualServerEndpoint,
  normalizeManualServerConfig,
  resolveFixedServerConfigFromEnv,
} = require('../src/services/config-store');

test('parseManualServerEndpoint handles bare IP, IP:port, URLs, and invalid input', () => {
  assert.equal(parseManualServerEndpoint(''), null);

  const bare = parseManualServerEndpoint('192.168.10.20');
  assert.equal(bare.host, '192.168.10.20');
  assert.equal(bare.httpPort, 3000);
  assert.equal(bare.wsPort, 3001);
  assert.equal(bare.displayAddress, '192.168.10.20:3000');

  const withPort = parseManualServerEndpoint('http://10.0.0.5:4000');
  assert.equal(withPort.host, '10.0.0.5');
  assert.equal(withPort.httpPort, 4000);
  assert.equal(withPort.wsPort, 3001);

  assert.throws(() => parseManualServerEndpoint('ftp://192.168.1.1'), /Unsupported server address protocol/);
});

test('normalizeManualServerConfig and resolveFixedServerConfigFromEnv resolve configured endpoints', () => {
  assert.equal(normalizeManualServerConfig({}), null);
  const manual = normalizeManualServerConfig({ manualServerAddress: 'signage.local:3100' });
  assert.equal(manual.host, 'signage.local');
  assert.equal(manual.httpPort, 3100);
  assert.equal(manual.source, 'manual-config');

  const fixed = resolveFixedServerConfigFromEnv({ AD_SERVER_FIXED_IP: '172.16.0.10' });
  assert.equal(fixed.host, '172.16.0.10');
  assert.equal(fixed.source, 'env-fixed-ip');
});
