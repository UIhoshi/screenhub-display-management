const log = require('electron-log');
const networkUtils = require('./utils/network');

const DEFAULT_BEACON_INTERVAL_MS = Number(process.env.AD_SERVER_BEACON_INTERVAL_MS || 5000);

function registerUdpDiscovery(server, options) {
  const { httpPort, wsPort, udpPort = 8888, beaconIntervalMs = DEFAULT_BEACON_INTERVAL_MS } = options;

  server.udpSocket.on('message', (msg, rinfo) => {
    try {
      const data = JSON.parse(msg.toString());
      if (data.type !== 'DISCOVERY' || !data.machineId) {
        return;
      }

      const approved = server.approvedDevices.has(data.machineId);
      const previous = server.discoveredDevices.get(data.machineId) || {};
      const settings = server.getDeviceSettings(data.machineId);
      const pairingCode = approved ? null : previous.pairingCode || server.generatePairingCode();
      const serverIp = server.resolveServerIpForClient(rinfo.address);
      server.discoveredDevices.set(data.machineId, {
        ...previous,
        ...settings,
        machineId: data.machineId,
        deviceName: data.deviceName || previous.deviceName,
        platform: data.platform || previous.platform,
        ip: rinfo.address,
        serverIp,
        approved,
        pairingCode,
        connected: server.clients.has(data.machineId),
        lastSeen: new Date().toISOString(),
      });
      server.logEvent('udp_discovery_request_handled', {
        category: 'discovery',
        machineId: data.machineId,
        clientIp: rinfo.address,
        serverIp,
        approved,
      });

      server.udpSocket.send(
        JSON.stringify({
          type: 'SERVER_ACK',
          serverIp,
          wsPort,
          httpPort,
          pairingRequired: true,
          approved,
          pairingCode,
        }),
        rinfo.port,
        rinfo.address
      );
    } catch (error) {
      log.error('UDP parse error', error);
    }
  });

  server.udpSocket.on('error', (error) => {
    log.error('UDP socket error', error);
  });

  const sendBeacon = () => {
    try {
      const targets = networkUtils.getBroadcastTargets();
      const serverIp = server.getPreferredServerIp();
      const payload = Buffer.from(
        JSON.stringify({
          type: 'SERVER_ANNOUNCE',
          serverIp,
          httpPort,
          wsPort,
          serverTime: new Date().toISOString(),
        })
      );
      for (const target of targets) {
        server.udpSocket.send(payload, udpPort, target, (error) => {
          if (error) {
            log.debug?.('UDP beacon send failed', { target, message: error.message });
          }
        });
      }
    } catch (_error) {
      // Best-effort beacon.
    }
  };

  let beaconTimer = null;
  if (beaconIntervalMs > 0) {
    beaconTimer = setInterval(sendBeacon, beaconIntervalMs);
  }

  return () => {
    if (beaconTimer) {
      clearInterval(beaconTimer);
      beaconTimer = null;
    }
  };
}

module.exports = registerUdpDiscovery;
