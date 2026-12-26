const test = require('node:test');
const assert = require('node:assert/strict');
const createSmbPusher = require('../src/backend/services/smb-pusher');

test('SMB pusher circuit breaker opens on failure and cools down', async () => {
  const fakeServer = {
    discoveredDevices: new Map([['DEV-X', { machineId: 'DEV-X', ip: '192.168.10.99' }]]),
    normalizeAssetRelativePath: (p) => p,
    createTraceId: () => 'tr_1',
    logEvent: () => {},
    updateDevice: () => {},
  };

  const pusher = createSmbPusher(fakeServer, {
    mediaRoot: 'Z:/non-existent-media-root',
    cooldownMs: 60000,
  });

  await assert.rejects(
    () => pusher.pushPlaylistAssetsToDevice('DEV-X', {
      items: [{ fileName: 'missing.mp4', type: 'video', size: 100 }],
    }),
    /Asset not found/
  );

  assert.equal(pusher.isSmbCircuitOpen('DEV-X'), true);

  await assert.rejects(
    () => pusher.pushPlaylistAssetsToDevice('DEV-X', {
      items: [{ fileName: 'missing.mp4', type: 'video', size: 100 }],
    }),
    /SMB circuit breaker open/
  );

  pusher.clearSmbCircuit('DEV-X');
  assert.equal(pusher.isSmbCircuitOpen('DEV-X'), false);
});
