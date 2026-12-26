const test = require('node:test');
const assert = require('node:assert/strict');
const {
  isPrivateLanIp,
  resolvePreferredLocalIp,
  computeCpuPercent,
} = require('../src/services/system-monitor');

test('isPrivateLanIp identifies RFC1918 IPv4 addresses', () => {
  assert.equal(isPrivateLanIp('10.0.0.1'), true);
  assert.equal(isPrivateLanIp('172.16.5.4'), true);
  assert.equal(isPrivateLanIp('172.31.255.254'), true);
  assert.equal(isPrivateLanIp('172.32.0.1'), false);
  assert.equal(isPrivateLanIp('192.168.1.100'), true);
  assert.equal(isPrivateLanIp('8.8.8.8'), false);
  assert.equal(isPrivateLanIp('not-an-ip'), false);
});

test('resolvePreferredLocalIp prefers private non-internal IPv4 addresses', () => {
  const ip = resolvePreferredLocalIp(() => ({
    Loopback: [{ family: 'IPv4', internal: true, address: '127.0.0.1' }],
    VPN: [{ family: 'IPv4', internal: false, address: '100.64.0.2' }],
    Ethernet: [{ family: 'IPv4', internal: false, address: '192.168.10.42' }],
  }));
  assert.equal(ip, '192.168.10.42');
});

test('computeCpuPercent computes bounded percentage from two snapshots', () => {
  const prev = [{ user: 100, sys: 50, idle: 850 }];
  const curr = [{ user: 200, sys: 100, idle: 1700 }];
  assert.equal(computeCpuPercent(prev, curr), 15);
  assert.equal(computeCpuPercent(null, curr), null);
});
