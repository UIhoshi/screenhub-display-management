const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const {
  getBroadcastTargets,
  getLanScanPrefixes,
  resolvePreferredLocalIp,
} = require('../src/services/system-monitor');
const {
  parseServerEndpointList,
  resolveConfiguredServerEndpoints,
  resolveStableMachineId,
} = require('../src/services/config-store');

const mockClientNics = () => ({
  'vEthernet (Default Switch)': [{ family: 'IPv4', internal: false, address: '172.20.0.1', netmask: '255.255.240.0' }],
  WiFi: [{ family: 'IPv4', internal: false, address: '192.168.10.42', netmask: '255.255.255.0' }],
  Ethernet: [{ family: 'IPv4', internal: false, address: '10.10.1.15', netmask: '255.255.255.0' }],
});

test('multi-NIC discovery helpers exclude virtual adapters and enumerate physical LAN subnets', () => {
  assert.equal(resolvePreferredLocalIp(mockClientNics), '192.168.10.42');
  assert.deepEqual(getBroadcastTargets(mockClientNics), ['192.168.10.255', '10.10.1.255', '255.255.255.255']);
  const prefixes = getLanScanPrefixes(mockClientNics).map((p) => p.prefix);
  assert.deepEqual(prefixes, ['192.168.10.', '10.10.1.']);
});

test('parseServerEndpointList supports multi-candidate failover endpoints', () => {
  const list = parseServerEndpointList('192.168.10.10:3000, signage.local ; 192.168.10.10:3000');
  assert.equal(list.length, 2);
  assert.equal(list[0].displayAddress, '192.168.10.10:3000');
  assert.equal(list[1].displayAddress, 'signage.local:3000');

  const resolved = resolveConfiguredServerEndpoints({ AD_SERVER_HOST: '10.0.0.2,10.0.0.3' }, {});
  assert.equal(resolved.length, 2);
});

test('resolveStableMachineId preserves legacy hostname on upgrade and generates unique ID on fresh clone', () => {
  const freshDir = fs.mkdtempSync(path.join(os.tmpdir(), 'screenhub-id-fresh-'));
  const upgradeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'screenhub-id-upg-'));
  try {
    const freshId = resolveStableMachineId({
      fs,
      crypto,
      os: { hostname: () => 'KIOSK-BASE' },
      userDataPath: freshDir,
      clientConfigPath: path.join(freshDir, 'client-config.json'),
      env: {},
    });
    assert.match(freshId, /^KIOSK-BASE-[0-9a-f]{6}$/);
    const freshIdAgain = resolveStableMachineId({
      fs,
      crypto,
      os: { hostname: () => 'KIOSK-BASE' },
      userDataPath: freshDir,
      clientConfigPath: path.join(freshDir, 'client-config.json'),
      env: {},
    });
    assert.equal(freshIdAgain, freshId);

    const legacyConfigPath = path.join(upgradeDir, 'client-config.json');
    fs.writeFileSync(legacyConfigPath, '{}');
    const upgradedId = resolveStableMachineId({
      fs,
      crypto,
      os: { hostname: () => 'LEGACY-SCREEN' },
      userDataPath: upgradeDir,
      clientConfigPath: legacyConfigPath,
      env: {},
    });
    assert.equal(upgradedId, 'LEGACY-SCREEN');
  } finally {
    fs.rmSync(freshDir, { recursive: true, force: true });
    fs.rmSync(upgradeDir, { recursive: true, force: true });
  }
});
