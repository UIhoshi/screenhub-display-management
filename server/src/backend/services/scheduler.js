const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function parseMinutes(hhmm) {
  const match = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(String(hhmm || '').trim());
  if (!match) {
    return null;
  }
  return Number(match[1]) * 60 + Number(match[2]);
}

function isRuleMatchingTime(rule, nowDate) {
  const startMin = parseMinutes(rule.startTime);
  const endMin = parseMinutes(rule.endTime);
  if (startMin === null || endMin === null || startMin === endMin) {
    return false;
  }

  const nowMin = nowDate.getHours() * 60 + nowDate.getMinutes();
  const days = Array.isArray(rule.daysOfWeek) && rule.daysOfWeek.length
    ? rule.daysOfWeek.map(Number)
    : null;
  const today = nowDate.getDay();

  if (startMin < endMin) {
    if (days && !days.includes(today)) {
      return false;
    }
    return nowMin >= startMin && nowMin < endMin;
  }

  // Overnight window (e.g. 22:00 - 06:00)
  if (nowMin >= startMin) {
    return !days || days.includes(today);
  }
  if (nowMin < endMin) {
    const yesterday = (today + 6) % 7;
    return !days || days.includes(yesterday);
  }
  return false;
}

function evaluateScheduleForDevice({ schedules = [], device = null, nowDate = new Date() }) {
  const enabled = (schedules || []).filter((rule) => rule && rule.enabled !== false && isRuleMatchingTime(rule, nowDate));
  if (!enabled.length) {
    return null;
  }

  const machineId = device?.machineId || null;
  const groups = Array.isArray(device?.groups) ? device.groups : [];

  if (machineId) {
    const deviceMatch = enabled.find((rule) => rule.targetType === 'device' && rule.targetId === machineId);
    if (deviceMatch) {
      return deviceMatch;
    }
  }

  if (groups.length) {
    const groupMatch = enabled.find((rule) => rule.targetType === 'group' && groups.includes(rule.targetId));
    if (groupMatch) {
      return groupMatch;
    }
  }

  return enabled.find((rule) => rule.targetType === 'global' || !rule.targetType) || null;
}

function createSchedulerService({ schedulesPath }) {
  function loadSchedules() {
    try {
      if (!fs.existsSync(schedulesPath)) {
        return [];
      }
      const parsed = JSON.parse(fs.readFileSync(schedulesPath, 'utf8'));
      return Array.isArray(parsed) ? parsed : [];
    } catch (_error) {
      return [];
    }
  }

  function saveSchedules(list) {
    fs.mkdirSync(path.dirname(schedulesPath), { recursive: true });
    fs.writeFileSync(schedulesPath, JSON.stringify(Array.isArray(list) ? list : [], null, 2));
  }

  function upsertSchedule(rule) {
    const startMin = parseMinutes(rule?.startTime);
    const endMin = parseMinutes(rule?.endTime);
    if (startMin === null || endMin === null || startMin === endMin) {
      throw new Error('Invalid schedule startTime/endTime (expected HH:MM and startTime != endTime)');
    }

    const list = loadSchedules();
    const id = rule.id || `sch_${Date.now().toString(36)}_${crypto.randomBytes(2).toString('hex')}`;
    const normalized = {
      id,
      name: String(rule.name || `${rule.startTime}-${rule.endTime}`).trim(),
      enabled: rule.enabled !== false,
      targetType: ['device', 'group', 'global'].includes(rule.targetType) ? rule.targetType : 'global',
      targetId: rule.targetType === 'global' ? '' : String(rule.targetId || '').trim(),
      daysOfWeek: Array.isArray(rule.daysOfWeek) ? rule.daysOfWeek.map(Number).filter((d) => d >= 0 && d <= 6) : [],
      startTime: String(rule.startTime).trim(),
      endTime: String(rule.endTime).trim(),
      action: rule.action === 'standby' ? 'standby' : 'playlist',
      mode: rule.mode || 'loop',
      items: Array.isArray(rule.items) ? rule.items : [],
      updatedAt: new Date().toISOString(),
    };

    const idx = list.findIndex((item) => item.id === id);
    if (idx >= 0) {
      list[idx] = normalized;
    } else {
      list.push(normalized);
    }
    saveSchedules(list);
    return normalized;
  }

  function deleteSchedule(id) {
    const list = loadSchedules();
    const next = list.filter((item) => item.id !== id);
    if (next.length === list.length) {
      return false;
    }
    saveSchedules(next);
    return true;
  }

  function evaluateForDevice(device, nowDate = new Date()) {
    return evaluateScheduleForDevice({
      schedules: loadSchedules(),
      device,
      nowDate,
    });
  }

  return {
    loadSchedules,
    saveSchedules,
    upsertSchedule,
    deleteSchedule,
    evaluateForDevice,
  };
}

module.exports = {
  parseMinutes,
  isRuleMatchingTime,
  evaluateScheduleForDevice,
  createSchedulerService,
};
