'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  decodeMiioPacket,
  deriveMiioKeyMaterial,
  encodeMiioPacket,
} = require('../dist/miotProtocol');
const {
  buildX20AreaCleanPayload,
  buildX20ActionPayload,
  mapX20ChargingState,
  mapX20Status,
  percentToX20FanMode,
  roomIdsFromTimerClean,
  RoborockClient,
  x20FanModeToPercent,
} = require('../dist/roborockClient');

test('miio packet codec round-trips and rejects tampering', () => {
  const token = '00112233445566778899aabbccddeeff';
  const body = Buffer.from(JSON.stringify({ id: 7, method: 'get_properties', params: [] }));
  const packet = encodeMiioPacket(body, 0x12345678, 1_700_000_000, token);

  assert.deepEqual(decodeMiioPacket(packet, token), body);
  const tampered = Buffer.from(packet);
  tampered[tampered.length - 1] ^= 0x01;
  assert.throws(() => decodeMiioPacket(tampered, token), /checksum/);
  assert.throws(() => deriveMiioKeyMaterial('bad-token'), /32 hexadecimal/);
});

test('official X20+ status and charging enums map to Matter semantics', () => {
  const expected = new Map([
    [1, 'cleaning'], [2, 'idle'], [3, 'paused'], [4, 'error'],
    [5, 'returning'], [6, 'docked'], [7, 'cleaning'], [8, 'servicing'],
    [9, 'servicing'], [10, 'returning'], [11, 'servicing'], [12, 'cleaning'],
    [13, 'docked'], [14, 'idle'], [19, 'servicing'], [21, 'paused'],
    [22, 'servicing'], [23, 'cleaning'],
  ]);
  for (const [raw, status] of expected) assert.equal(mapX20Status(raw), status);
  assert.equal(mapX20Status(255), undefined);
  assert.equal(mapX20ChargingState(1), 'charging');
  assert.equal(mapX20ChargingState(2), 'notCharging');
  assert.equal(mapX20ChargingState(5), 'notCharging');
  assert.equal(mapX20ChargingState(3), 'full');
});

test('fan modes use the X20+ 0..3 MIoT enum', () => {
  assert.deepEqual([0, 1, 2, 3].map(x20FanModeToPercent), [25, 50, 75, 100]);
  assert.deepEqual([25, 50, 75, 100].map(percentToX20FanMode), [0, 1, 2, 3]);
});

test('room IDs are discovered from local schedule strings', () => {
  const schedule = '2-0-09:00-0100010-1-1-1-0-0;1-3-18:00-0111110-1-1-3-32-2,1,4,7';
  assert.deepEqual(roomIdsFromTimerClean(schedule), [1, 2, 4, 7]);
  assert.deepEqual(roomIdsFromTimerClean(''), []);
});

test('all X20+ actions use exact local MIoT envelopes', () => {
  assert.deepEqual(buildX20ActionPayload(2, 1), {
    did: 'call-2-1', siid: 2, aiid: 1, in: [],
  });
  assert.deepEqual(buildX20ActionPayload(2, 2), {
    did: 'call-2-2', siid: 2, aiid: 2, in: [],
  });
  assert.deepEqual(buildX20ActionPayload(3, 1), {
    did: 'call-3-1', siid: 3, aiid: 1, in: [],
  });
  assert.deepEqual(buildX20ActionPayload(7, 1), {
    did: 'call-7-1', siid: 7, aiid: 1, in: [],
  });
});

test('selected rooms use Xiaomi c102gl area-clean payload and preserve modes', () => {
  assert.deepEqual(buildX20AreaCleanPayload([8, 4, 8, -1], 3, 2), {
    did: 'call-4-1', siid: 4, aiid: 1,
    in: [
      { piid: 1, value: 18 },
      {
        piid: 10,
        value: JSON.stringify({ selects: [[4, 1, 3, 2, 1], [8, 1, 3, 2, 1]] }),
      },
    ],
  });
  assert.throws(() => buildX20AreaCleanPayload([], 1, 2), /No valid/);
  assert.throws(() => buildX20AreaCleanPayload([4], 99, 2), /cleaning mode/);
  assert.throws(() => buildX20AreaCleanPayload([4], 1, 99), /mop mode/);
});

test('cleanSegments reads current modes then sends the verified area action', async () => {
  const calls = [];
  const noop = () => {};
  const client = new RoborockClient(
    '192.0.2.10',
    '0'.repeat(32),
    { info: noop, debug: noop, warn: noop, error: noop },
  );
  client.protocol.destroy();
  client.protocol = {
    call: async (method, params) => {
      calls.push([method, params]);
      if (method === 'get_properties') {
        return [
          { did: 'homebridge-x20', siid: 4, piid: 4, code: 0, value: 3 },
          { did: 'homebridge-x20', siid: 4, piid: 5, code: 0, value: 2 },
        ];
      }
      return { code: 0 };
    },
    destroy: noop,
    isReady: () => true,
  };

  await client.cleanSegments([8, 4, 8]);
  assert.deepEqual(calls, [
    ['get_properties', [
      { did: 'homebridge-x20', siid: 4, piid: 4 },
      { did: 'homebridge-x20', siid: 4, piid: 5 },
    ]],
    ['action', {
      did: 'call-4-1', siid: 4, aiid: 1,
      in: [
        { piid: 1, value: 18 },
        {
          piid: 10,
          value: JSON.stringify({ selects: [[4, 1, 3, 2, 1], [8, 1, 3, 2, 1]] }),
        },
      ],
    }],
  ]);
  client.destroy();
});

test('cleanSegments fails closed when current modes cannot be read', async () => {
  const calls = [];
  const noop = () => {};
  const client = new RoborockClient(
    '192.0.2.10',
    '0'.repeat(32),
    { info: noop, debug: noop, warn: noop, error: noop },
  );
  client.protocol.destroy();
  client.protocol = {
    call: async (method, params) => {
      calls.push([method, params]);
      return [{ did: 'homebridge-x20', siid: 4, piid: 4, code: -1 }];
    },
    destroy: noop,
    isReady: () => true,
  };

  await assert.rejects(client.cleanSegments([4, 8]), /could not read cleaning mode/);
  assert.equal(calls.length, 1);
  client.destroy();
});

test('commands cannot interleave with room preference read and start action', async () => {
  const actionDids = [];
  const noop = () => {};
  let releaseModes;
  let markModesStarted;
  const modesStarted = new Promise((resolve) => { markModesStarted = resolve; });
  const modesGate = new Promise((resolve) => { releaseModes = resolve; });
  const client = new RoborockClient(
    '192.0.2.10',
    '0'.repeat(32),
    { info: noop, debug: noop, warn: noop, error: noop },
  );
  client.protocol.destroy();
  client.protocol = {
    call: async (method, params) => {
      if (method === 'get_properties') {
        markModesStarted();
        await modesGate;
        return [
          { did: 'homebridge-x20', siid: 4, piid: 4, code: 0, value: 3 },
          { did: 'homebridge-x20', siid: 4, piid: 5, code: 0, value: 2 },
        ];
      }
      actionDids.push(params.did);
      return { code: 0 };
    },
    destroy: noop,
    isReady: () => true,
  };

  const start = client.cleanSegments([4, 8]);
  await modesStarted;
  const stop = client.pauseCleaning();
  releaseModes();
  await Promise.all([start, stop]);
  assert.deepEqual(actionDids, ['call-4-1', 'call-2-2']);
  client.destroy();
});

test('actions reject responses that omit an explicit success code', async () => {
  const noop = () => {};
  const client = new RoborockClient(
    '192.0.2.10',
    '0'.repeat(32),
    { info: noop, debug: noop, warn: noop, error: noop },
  );
  client.protocol.destroy();
  client.protocol = {
    call: async () => ({}),
    destroy: noop,
    isReady: () => true,
  };

  await assert.rejects(client.pauseCleaning(), /code missing/);
  client.destroy();
});
