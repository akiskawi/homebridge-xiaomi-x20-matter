'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { MatterVacuumBridge } = require('../dist/matterBridge');

function harness(overrides = {}) {
  const calls = [];
  let accessory;
  const client = {
    getStableId: () => '123456789',
    startCleaning: async () => calls.push(['start']),
    pauseCleaning: async () => calls.push(['stop']),
    returnToDock: async () => calls.push(['dock']),
    setFanSpeed: async (speed) => calls.push(['fan', speed]),
    cleanSegments: async (ids) => calls.push(['rooms', ids]),
    getState: async () => ({
      status: 'cleaning', rawStatus: 1, batteryLevel: 80, fanSpeed: 50,
      errorCode: 0, cleanArea: 1, cleanTime: 60, chargingState: 'notCharging',
    }),
    ...overrides,
  };
  const matter = {
    uuid: { generate: (value) => value },
    deviceTypes: { RoboticVacuumCleaner: 'rvc' },
    clusterNames: {
      RvcRunMode: 'rvcRunMode', RvcCleanMode: 'rvcCleanMode',
      RvcOperationalState: 'rvcOperationalState', PowerSource: 'powerSource',
      ServiceArea: 'serviceArea',
    },
    registerPlatformAccessories: async (_plugin, _platform, items) => {
      [accessory] = items;
    },
    updatePlatformAccessories: async () => {},
    unregisterPlatformAccessories: async () => {},
  };
  const noop = () => {};
  const bridge = new MatterVacuumBridge(
    {
      name: 'X20+', ip: '192.0.2.10', token: '0'.repeat(32),
      rooms: [{ name: 'Kitchen', segmentId: 1 }, { name: 'Hall', segmentId: 4 }],
    },
    client,
    { matter },
    { info: noop, debug: noop, warn: noop, error: noop },
    new Map(),
  );
  return { bridge, calls, getAccessory: () => accessory };
}

test('selecting areas stores selection without moving the vacuum', async () => {
  const h = harness();
  await h.bridge.start();
  const accessory = h.getAccessory();

  await accessory.handlers.serviceArea.selectAreas({ newAreas: [4, 1] });
  assert.deepEqual(h.calls, []);
  assert.deepEqual(accessory.clusters.serviceArea.selectedAreas, [4, 1]);
  assert.equal(accessory.clusters.serviceArea.currentArea, null);

  await accessory.handlers.rvcRunMode.changeToMode({ newMode: 1 });
  assert.deepEqual(h.calls, [['rooms', [4, 1]]]);
  await h.bridge.stop();
});

test('Idle stops while goHome alone sends the dock action', async () => {
  const h = harness();
  await h.bridge.start();
  const accessory = h.getAccessory();

  await accessory.handlers.rvcRunMode.changeToMode({ newMode: 0 });
  await accessory.handlers.rvcOperationalState.goHome();
  assert.deepEqual(h.calls, [['stop'], ['dock']]);
  await h.bridge.stop();
});

test('device action failures propagate to the Matter command', async () => {
  const h = harness({ pauseCleaning: async () => { throw new Error('rejected'); } });
  await h.bridge.start();
  const accessory = h.getAccessory();

  await assert.rejects(
    accessory.handlers.rvcOperationalState.pause(),
    /rejected/,
  );
  await h.bridge.stop();
});

test('raw X20+ states map to native Matter clusters without guessing current room', async () => {
  const h = harness();
  await h.bridge.start();
  const accessory = h.getAccessory();

  await h.bridge.updateState({
    status: 'paused', rawStatus: 3, batteryLevel: 55, fanSpeed: 75,
    errorCode: 0, cleanArea: 12, cleanTime: 600, chargingState: 'notCharging',
  });
  assert.equal(accessory.clusters.rvcRunMode.currentMode, 1);
  assert.equal(accessory.clusters.rvcOperationalState.operationalState, 2);
  assert.equal(accessory.clusters.powerSource.batPercentRemaining, 110);
  assert.equal(accessory.clusters.serviceArea.currentArea, null);

  await h.bridge.updateState({
    status: 'servicing', rawStatus: 9, batteryLevel: 56, fanSpeed: 75,
    errorCode: 0, cleanArea: 12, cleanTime: 600, chargingState: 'notCharging',
  });
  assert.equal(accessory.clusters.rvcRunMode.currentMode, 0);
  assert.equal(accessory.clusters.rvcOperationalState.operationalState, 0x42);

  await h.bridge.updateState({
    status: 'servicing', rawStatus: 9, batteryLevel: 56, fanSpeed: 75,
    errorCode: 0, cleanArea: 12, cleanTime: 600, chargingState: 'notCharging',
    workMode: 18, taskStatus: 3,
  });
  assert.equal(accessory.clusters.rvcRunMode.currentMode, 1);
  assert.equal(accessory.clusters.rvcOperationalState.operationalState, 0x42);

  await h.bridge.updateState({
    status: 'cleaning', rawStatus: 1, batteryLevel: 56, fanSpeed: 75,
    errorCode: 8, cleanArea: 12, cleanTime: 600, chargingState: 'notCharging',
  });
  assert.equal(accessory.clusters.rvcOperationalState.operationalState, 3);

  await h.bridge.updateState({
    status: 'docked', rawStatus: 13, batteryLevel: 99, fanSpeed: 75,
    errorCode: 0, cleanArea: 12, cleanTime: 600, chargingState: 'charging',
  });
  assert.equal(accessory.clusters.rvcOperationalState.operationalState, 0x42);
  assert.equal(accessory.clusters.powerSource.batChargeState, 2);
  await h.bridge.stop();
});

test('dock servicing, water state, and Xiaomi faults use native Matter semantics', async () => {
  const h = harness();
  await h.bridge.start();
  const accessory = h.getAccessory();
  const base = {
    status: 'servicing', batteryLevel: 80, fanSpeed: 50,
    cleanArea: 1, cleanTime: 60, chargingState: 'charging',
  };

  for (const rawStatus of [8, 9, 19, 22]) {
    await h.bridge.updateState({ ...base, rawStatus, errorCode: 0 });
    assert.equal(accessory.clusters.rvcOperationalState.operationalState, 0x41);
    assert.deepEqual(
      accessory.clusters.rvcOperationalState.operationalError,
      { errorStateId: 0 },
    );
  }

  await h.bridge.updateState({ ...base, status: 'error', rawStatus: 1, errorCode: 5 });
  assert.equal(accessory.clusters.rvcOperationalState.operationalState, 3);
  assert.equal(accessory.clusters.rvcOperationalState.operationalError.errorStateId, 0x4D);
  assert.match(
    accessory.clusters.rvcOperationalState.operationalError.errorStateDetails,
    /cepillo principal/i,
  );

  await h.bridge.updateState({ ...base, status: 'error', rawStatus: 21, errorCode: 0 });
  assert.equal(accessory.clusters.rvcOperationalState.operationalState, 3);
  assert.equal(accessory.clusters.rvcOperationalState.operationalError.errorStateId, 0x44);

  await h.bridge.updateState({ ...base, status: 'servicing', rawStatus: 9, errorCode: 68 });
  assert.equal(accessory.clusters.rvcOperationalState.operationalState, 0x41);
  assert.deepEqual(
    accessory.clusters.rvcOperationalState.operationalError,
    { errorStateId: 0 },
  );

  await h.bridge.stop();
});
