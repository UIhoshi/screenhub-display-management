const test = require('node:test');
const assert = require('node:assert/strict');
const { evaluateScheduleForDevice, parseMinutes } = require('../src/backend/services/scheduler');

test('parseMinutes validates HH:MM format', () => {
  assert.equal(parseMinutes('08:30'), 510);
  assert.equal(parseMinutes('24:00'), null);
});

test('evaluateScheduleForDevice respects priority device > group > global and overnight windows', () => {
  const schedules = [
    { id: 'global-day', targetType: 'global', startTime: '08:00', endTime: '20:00', action: 'playlist', items: [{ path: 'g.png' }] },
    { id: 'group-standby', targetType: 'group', targetId: 'Lobby', startTime: '22:00', endTime: '06:00', action: 'standby', daysOfWeek: [1] },
    { id: 'dev-override', targetType: 'device', targetId: 'DEV-1', startTime: '09:00', endTime: '12:00', action: 'standby' },
  ];

  // Monday 10:00 -> device override beats global
  const mon10 = new Date(2026, 11, 21, 10, 0);
  assert.equal(evaluateScheduleForDevice({ schedules, device: { machineId: 'DEV-1', groups: ['Lobby'] }, nowDate: mon10 })?.id, 'dev-override');

  // Tuesday 02:00 -> overnight from Monday (day=1) matches group-standby
  const tue02 = new Date(2026, 11, 22, 2, 0);
  assert.equal(evaluateScheduleForDevice({ schedules, device: { machineId: 'DEV-2', groups: ['Lobby'] }, nowDate: tue02 })?.id, 'group-standby');
});
