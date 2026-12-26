const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createDeviceRegistry, normalizeGroupList } = require('../src/backend/services/device-registry');

test('normalizeGroupList trims and deduplicates tags', () => {
  assert.deepEqual(normalizeGroupList('Lobby, Elevator; Lobby , '), ['Lobby', 'Elevator']);
});

test('device registry persists devices across cold restart and marks them disconnected', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'screenhub-reg-'));
  try {
    const registryPath = path.join(dir, 'devices-registry.json');
    const reg1 = createDeviceRegistry({ registryPath });
    const map1 = new Map([
      ['DEV-01', { machineId: 'DEV-01', deviceName: 'Lobby', ip: '192.168.10.21', approved: true, connected: true, groups: ['Lobby'] }],
    ]);
    reg1.saveDevices(map1);
    reg1.setDeviceGroups(map1, 'DEV-01', 'Lobby, HallA');

    const reg2 = createDeviceRegistry({ registryPath });
    const loaded = reg2.loadInitialDevices(new Set(['DEV-01']));
    assert.equal(loaded.size, 1);
    const dev = loaded.get('DEV-01');
    assert.equal(dev.connected, false);
    assert.equal(dev.approved, true);
    assert.deepEqual(dev.groups, ['Lobby', 'HallA']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
