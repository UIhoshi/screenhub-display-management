const os = require('os');

const VIRTUAL_NIC_PATTERN = /vethernet|wsl|hyper-v|vmware|vmnet|virtualbox|vbox|docker|tailscale|zerotier|loopback|teredo|isatap|wireguard|nordlynx|hamachi|bluetooth/i;

function isVirtualInterfaceName(name) {
  return VIRTUAL_NIC_PATTERN.test(String(name || ''));
}

function isPrivateLanIp(address) {
  const parts = String(address || '').split('.').map((part) => Number(part));
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return false;
  }

  return (
    parts[0] === 10 ||
    (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) ||
    (parts[0] === 192 && parts[1] === 168)
  );
}

function isLinkLocalIp(address) {
  return String(address || '').startsWith('169.254.');
}

function ipv4ToInt(ip) {
  const parts = String(ip || '').split('.').map((part) => Number(part));
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return null;
  }
  return (((parts[0] << 24) >>> 0) + ((parts[1] << 16) >>> 0) + ((parts[2] << 8) >>> 0) + (parts[3] >>> 0)) >>> 0;
}

function intToIpv4(num) {
  const unsigned = num >>> 0;
  return [
    (unsigned >>> 24) & 255,
    (unsigned >>> 16) & 255,
    (unsigned >>> 8) & 255,
    unsigned & 255,
  ].join('.');
}

function computeSubnetBroadcast(address, netmask) {
  const ipInt = ipv4ToInt(address);
  const maskInt = ipv4ToInt(netmask || '255.255.255.0');
  if (ipInt === null || maskInt === null) {
    return null;
  }
  const broadcastInt = (ipInt | (~maskInt >>> 0)) >>> 0;
  return intToIpv4(broadcastInt);
}

function getNetworkInterfacesInfo(networkInterfacesFn = os.networkInterfaces) {
  const interfaces = typeof networkInterfacesFn === 'function' ? networkInterfacesFn() : {};
  const list = [];

  for (const [name, entries] of Object.entries(interfaces || {})) {
    for (const entry of entries || []) {
      if (!entry || entry.family !== 'IPv4' || entry.internal) {
        continue;
      }
      const address = entry.address;
      const netmask = entry.netmask || '255.255.255.0';
      const isVirtual = isVirtualInterfaceName(name);
      const isPrivate = isPrivateLanIp(address);
      const isLinkLocal = isLinkLocalIp(address);
      const broadcast = computeSubnetBroadcast(address, netmask);
      const rank = (isVirtual ? 0 : 100) + (isPrivate ? 20 : 0) + (isLinkLocal ? -50 : 0);
      list.push({
        name,
        address,
        netmask,
        broadcast,
        isVirtual,
        isPrivate,
        isLinkLocal,
        rank,
      });
    }
  }

  return list.sort((left, right) => right.rank - left.rank);
}

function getLocalIPv4Addresses(networkInterfacesFn = os.networkInterfaces) {
  return getNetworkInterfacesInfo(networkInterfacesFn).map((entry) => entry.address);
}

function getBroadcastTargets(networkInterfacesFn = os.networkInterfaces) {
  const entries = getNetworkInterfacesInfo(networkInterfacesFn).filter((entry) => !entry.isLinkLocal);
  const physicalPrivate = entries.filter((entry) => !entry.isVirtual && entry.isPrivate && entry.broadcast);
  const source = physicalPrivate.length ? physicalPrivate : entries.filter((entry) => Boolean(entry.broadcast));
  const targets = new Set(source.map((entry) => entry.broadcast));
  targets.add('255.255.255.255');
  return Array.from(targets);
}

function getPreferredServerIp(networkInterfacesFn = os.networkInterfaces) {
  const ranked = getNetworkInterfacesInfo(networkInterfacesFn);
  return ranked[0]?.address || '127.0.0.1';
}

function getIpv4PrefixScore(left, right) {
  const leftParts = String(left || '').split('.');
  const rightParts = String(right || '').split('.');
  let score = 0;
  for (let index = 0; index < 4; index += 1) {
    if (leftParts[index] !== rightParts[index]) {
      break;
    }
    score += 1;
  }
  return score;
}

function resolveServerIpForClient(clientIp, networkInterfacesFn = os.networkInterfaces) {
  const entries = getNetworkInterfacesInfo(networkInterfacesFn);
  if (!entries.length) {
    return getPreferredServerIp(networkInterfacesFn);
  }

  const ranked = entries
    .map((entry) => ({
      address: entry.address,
      score: entry.rank + getIpv4PrefixScore(entry.address, clientIp) * 5,
    }))
    .sort((left, right) => right.score - left.score);

  return ranked[0]?.address || getPreferredServerIp(networkInterfacesFn);
}

module.exports = {
  isVirtualInterfaceName,
  isPrivateLanIp,
  isLinkLocalIp,
  ipv4ToInt,
  intToIpv4,
  computeSubnetBroadcast,
  getNetworkInterfacesInfo,
  getLocalIPv4Addresses,
  getBroadcastTargets,
  getPreferredServerIp,
  getIpv4PrefixScore,
  resolveServerIpForClient,
};
