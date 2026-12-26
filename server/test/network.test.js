const test = require('node:test');
const assert = require('node:assert/strict');
const {
  isVirtualInterfaceName,
  computeSubnetBroadcast,
  getBroadcastTargets,
  getPreferredServerIp,
  resolveServerIpForClient,
} = require('../src/backend/utils/network');

const mockNics = () => ({
  'vEthernet (WSL)': [{ family: 'IPv4', internal: false, address: '172.28.112.1', netmask: '255.255.240.0' }],
  'VMware Network Adapter VMnet8': [{ family: 'IPv4', internal: false, address: '192.168.56.1', netmask: '255.255.255.0' }],
  Ethernet: [{ family: 'IPv4', internal: false, address: '192.168.10.10', netmask: '255.255.255.0' }],
});

test('isVirtualInterfaceName detects WSL/VMware/Docker/Hyper-V adapters', () => {
  assert.equal(isVirtualInterfaceName('vEthernet (WSL)'), true);
  assert.equal(isVirtualInterfaceName('DockerNAT'), true);
  assert.equal(isVirtualInterfaceName('Ethernet'), false);
  assert.equal(isVirtualInterfaceName('WLAN'), false);
});

test('computeSubnetBroadcast computes directed subnet broadcast address', () => {
  assert.equal(computeSubnetBroadcast('192.168.10.10', '255.255.255.0'), '192.168.10.255');
  assert.equal(computeSubnetBroadcast('172.16.4.12', '255.255.240.0'), '172.16.15.255');
});

test('getBroadcastTargets, getPreferredServerIp, and resolveServerIpForClient prefer physical LAN over virtual NICs', () => {
  assert.equal(getPreferredServerIp(mockNics), '192.168.10.10');
  assert.equal(resolveServerIpForClient('192.168.10.55', mockNics), '192.168.10.10');
  assert.deepEqual(getBroadcastTargets(mockNics), ['192.168.10.255', '255.255.255.255']);
});
