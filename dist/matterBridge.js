"use strict";
/**
 * matterBridge.ts
 *
 * Registers each Xiaomi X20+ as a Matter RoboticVacuumCleaner accessory
 * using the Homebridge 2.0 built-in api.matter API.
 *
 * NO @project-chip/matter-node.js dependency needed —
 * Homebridge 2.0 bundles matter.js internally and exposes it via api.matter.
 *
 * Clusters used:
 *  - rvcRunMode        → Idle / Cleaning run modes
 *  - rvcCleanMode      → Fan speed / cleaning intensity
 *  - rvcOperationalState → Running, Paused, Docked, Charging, Error + commands
 *  - powerSource       → Battery level + charge state
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.MatterVacuumBridge = void 0;
const settings_1 = require("./settings");
// ── Run mode constants (must match supportedModes indices) ───────────────────
const RUN_MODE_IDLE = 0;
const RUN_MODE_CLEANING = 1;
// ── Clean mode constants ─────────────────────────────────────────────────────
const CLEAN_MODE_QUIET = 0;
const CLEAN_MODE_BALANCED = 1;
const CLEAN_MODE_TURBO = 2;
const CLEAN_MODE_MAX = 3;
const CLEAN_MODE_SWEEP_AND_MOP = 4;
const CLEAN_MODE_MOP_ONLY = 5;
const CLEAN_MODE_SWEEP_ONLY = 6;
const CLEAN_MODE_SWEEP_THEN_MOP = 7;
const CLEAN_MODE_PRESETS = {
    [CLEAN_MODE_QUIET]: { fanPercent: 25 },
    [CLEAN_MODE_BALANCED]: { fanPercent: 50 },
    [CLEAN_MODE_TURBO]: { fanPercent: 75 },
    [CLEAN_MODE_MAX]: { fanPercent: 100 },
    [CLEAN_MODE_SWEEP_AND_MOP]: { fanPercent: 50, cleanMode: 'sweepAndMop', waterLevel: 2 },
    [CLEAN_MODE_MOP_ONLY]: { fanPercent: 25, cleanMode: 'mopOnly', waterLevel: 3 }, //deep clean
    [CLEAN_MODE_SWEEP_ONLY]: { fanPercent: 75, cleanMode: 'sweepOnly' },
    [CLEAN_MODE_SWEEP_THEN_MOP]: { fanPercent: 75, cleanMode: 'sweepThenMop', waterLevel: 2 },
};
// ── Matter RVC mode tags ────────────────────────────────────────────────────
// Apple Home uses the semantic tags as the visible mode names. Keep the
// required Vacuum tag on every mode, then add semantic tags for fan levels.
const MODE_TAG_AUTO = 0x0000;
const MODE_TAG_QUIET = 0x0002;
const MODE_TAG_MAX = 0x0007;
const MODE_TAG_DEEP_CLEAN = 0x4000;
const MODE_TAG_VACUUM = 0x4001;
const SUPPORTED_RUN_MODES = [
    {
        label: 'Idle',
        mode: RUN_MODE_IDLE,
        modeTags: [{ value: 0x4000 }], // ModeTag.Idle
    },
    {
        label: 'Cleaning',
        mode: RUN_MODE_CLEANING,
        modeTags: [{ value: 0x4001 }], // ModeTag.Cleaning
    },
];
const SUPPORTED_CLEAN_MODES = [
    {
        label: 'Quiet',
        mode: CLEAN_MODE_QUIET,
        modeTags: [{ value: MODE_TAG_VACUUM }, { value: MODE_TAG_QUIET }],
    },
    {
        label: 'Balanced',
        mode: CLEAN_MODE_BALANCED,
        modeTags: [{ value: MODE_TAG_VACUUM }, { value: MODE_TAG_AUTO }],
    },
    {
        label: 'Turbo',
        mode: CLEAN_MODE_TURBO,
        modeTags: [
            { value: MODE_TAG_VACUUM },
            { value: MODE_TAG_DEEP_CLEAN },
        ],
    },
    {
        label: 'Max',
        mode: CLEAN_MODE_MAX,
        modeTags: [{ value: MODE_TAG_VACUUM }, { value: MODE_TAG_MAX }],
    },
    {
        label: 'Sweep & Mop',
        mode: CLEAN_MODE_SWEEP_AND_MOP,
        modeTags: [{ value: MODE_TAG_VACUUM }, { value: MODE_TAG_AUTO }],
    },
    {
        label: 'Mop Only',
        mode: CLEAN_MODE_MOP_ONLY,
        modeTags: [{ value: MODE_TAG_DEEP_CLEAN }],
    },
    {
        label: 'Sweep Only',
        mode: CLEAN_MODE_SWEEP_ONLY,
        modeTags: [{ value: MODE_TAG_VACUUM }],
    },
    {
        label: 'Sweep then Mop',
        mode: CLEAN_MODE_SWEEP_THEN_MOP,
        modeTags: [{ value: MODE_TAG_VACUUM }, { value: MODE_TAG_DEEP_CLEAN }],
    },
];
// ── RvcOperationalState values (from Matter spec / matter.js) ────────────────
// These numeric values are stable across matter.js versions.
const OP_STATE_STOPPED = 0x00;
const OP_STATE_RUNNING = 0x01;
const OP_STATE_PAUSED = 0x02;
const OP_STATE_ERROR = 0x03;
const OP_STATE_SEEKING_CHARGER = 0x40; // RVC-specific
const OP_STATE_CHARGING = 0x41; // RVC-specific
const OP_STATE_DOCKED = 0x42; // RVC-specific
// ── Matter RVC operational error states ─────────────────────────────────────
const OP_ERROR_NONE = 0x00;
const OP_ERROR_UNABLE_TO_COMPLETE = 0x02;
const OP_ERROR_DUST_BIN_MISSING = 0x42;
const OP_ERROR_WATER_TANK_EMPTY = 0x44;
const OP_ERROR_WATER_TANK_MISSING = 0x45;
const OP_ERROR_WHEELS_JAMMED = 0x4C;
const OP_ERROR_BRUSH_JAMMED = 0x4D;
const OP_ERROR_NAVIGATION_SENSOR_OBSCURED = 0x4E;
// Xiaomi code 68 is a consumable/maintenance warning, not a cleaning failure.
// Matter only accepts OperationalError while the RVC itself is in Error, so
// keep controls enabled instead of misrepresenting this warning as a fault.
const MAINTENANCE_ONLY_FAULTS = new Set([68]);
// ── Matter PowerSource values ───────────────────────────────────────────────
const BATTERY_CHARGE_STATE_UNKNOWN = 0;
const BATTERY_CHARGE_STATE_CHARGING = 1;
const BATTERY_CHARGE_STATE_FULL = 2;
const BATTERY_CHARGE_STATE_NOT_CHARGING = 3;
// ── Fan speed % → clean mode index ──────────────────────────────────────────
function fanSpeedToCleanMode(speedPercent) {
    if (speedPercent <= 25)
        return CLEAN_MODE_QUIET;
    if (speedPercent <= 50)
        return CLEAN_MODE_BALANCED;
    if (speedPercent <= 75)
        return CLEAN_MODE_TURBO;
    return CLEAN_MODE_MAX;
}
//Helper for states
function stateToCleanMode(state) {
    switch (state.cleanSet) {
        case 198656:
            return CLEAN_MODE_SWEEP_AND_MOP;
        case 198657:
            return CLEAN_MODE_MOP_ONLY;
        case 198658:
            return CLEAN_MODE_SWEEP_ONLY;
        case 198659:
            return CLEAN_MODE_SWEEP_THEN_MOP;
        default:
            return fanSpeedToCleanMode(state.fanSpeed);
    }
}
// ── Clean mode index → fan speed % ──────────────────────────────────────────
const CLEAN_MODE_TO_SPEED = {
    [CLEAN_MODE_QUIET]: 25,
    [CLEAN_MODE_BALANCED]: 50,
    [CLEAN_MODE_TURBO]: 75,
    [CLEAN_MODE_MAX]: 100,
};
// ── Xiaomi X20+ status → Matter operational state ───────────────────────────
const STATUS_TO_OP_STATE = {
    cleaning: OP_STATE_RUNNING,
    servicing: OP_STATE_RUNNING,
    returning: OP_STATE_SEEKING_CHARGER,
    paused: OP_STATE_PAUSED,
    idle: OP_STATE_STOPPED,
    error: OP_STATE_ERROR,
};
// The X20+ reports these dock-side washing/drying states as servicing. They
// are stationary dock operations, not travel back to the charger.
const DOCK_SERVICE_STATUSES = new Set([8, 9, 19, 22]);
function operationalStateFor(state) {
    if (roborockErrorToMatterError(state).errorStateId !== OP_ERROR_NONE) {
        return OP_STATE_ERROR;
    }
    if (state.status === 'docked' || DOCK_SERVICE_STATUSES.has(state.rawStatus)) {
        if (state.rawStatus === 13)
            return OP_STATE_DOCKED;
        return state.chargingState === 'charging'
            ? OP_STATE_CHARGING
            : OP_STATE_DOCKED;
    }
    return STATUS_TO_OP_STATE[state.status];
}
function isCleaningRunMode(state) {
    const cleaningWorkModes = new Set([2, 4, 13, 18, 19, 20, 24]);
    return state.status === 'cleaning'
        || state.rawStatus === 3
        || (state.status === 'servicing' && cleaningWorkModes.has(state.workMode ?? -1));
}
const OPERATIONAL_STATE_LIST = [
    { operationalStateId: OP_STATE_STOPPED },
    { operationalStateId: OP_STATE_RUNNING },
    { operationalStateId: OP_STATE_PAUSED },
    { operationalStateId: OP_STATE_ERROR },
    { operationalStateId: OP_STATE_SEEKING_CHARGER },
    { operationalStateId: OP_STATE_CHARGING },
    { operationalStateId: OP_STATE_DOCKED },
];
const DEFAULT_MAP_ID = 1;
const XIAOMI_FAULTS = new Map([
    [5, { id: OP_ERROR_BRUSH_JAMMED, details: 'El cepillo principal está bloqueado.' }],
    [6, { id: OP_ERROR_BRUSH_JAMMED, details: 'El cepillo lateral está bloqueado.' }],
    [7, { id: OP_ERROR_WHEELS_JAMMED, details: 'Una rueda está bloqueada.' }],
    [9, { id: OP_ERROR_DUST_BIN_MISSING, details: 'Falta el depósito de polvo.' }],
    [60, { id: OP_ERROR_NAVIGATION_SENSOR_OBSCURED, details: 'Revisar el sensor óptico.' }],
    [63, { id: OP_ERROR_WATER_TANK_MISSING, details: 'Falta el depósito de agua.' }],
    [69, { id: OP_ERROR_UNABLE_TO_COMPLETE, details: 'El recorrido está bloqueado.' }],
    [71, { id: OP_ERROR_NAVIGATION_SENSOR_OBSCURED, details: 'Revisar y limpiar el sensor láser.' }],
    [72, { id: OP_ERROR_NAVIGATION_SENSOR_OBSCURED, details: 'La tapa del sensor láser está trabada.' }],
    [73, { id: OP_ERROR_NAVIGATION_SENSOR_OBSCURED, details: 'Revisar y limpiar el sensor de bordes.' }],
]);
function roborockErrorToMatterError(state) {
    if ((state.errorCode === 0 || MAINTENANCE_ONLY_FAULTS.has(state.errorCode))
        && state.rawStatus !== 21) {
        return { errorStateId: OP_ERROR_NONE };
    }
    if (state.rawStatus === 21 && state.errorCode === 0) {
        return {
            errorStateId: OP_ERROR_WATER_TANK_EMPTY,
            errorStateDetails: 'Revisar el depósito de agua limpia y vaciar el de agua sucia.',
        };
    }
    const fault = XIAOMI_FAULTS.get(state.errorCode);
    return {
        errorStateId: fault?.id ?? OP_ERROR_UNABLE_TO_COMPLETE,
        errorStateDetails: fault?.details ?? `La aspiradora reportó la falla Xiaomi ${state.errorCode}.`,
    };
}
function batteryChargeStateFor(state) {
    if (state.chargingState === 'full' || state.rawStatus === 13) {
        return BATTERY_CHARGE_STATE_FULL;
    }
    if (state.chargingState === 'charging') {
        return BATTERY_CHARGE_STATE_CHARGING;
    }
    if (state.chargingState === 'unknown') {
        return BATTERY_CHARGE_STATE_UNKNOWN;
    }
    return BATTERY_CHARGE_STATE_NOT_CHARGING;
}
function normalizeModel(model) {
    const trimmed = model.trim();
    return (trimmed || 'Xiaomi X20+').slice(0, 32);
}
function cloneModes(modes) {
    return modes.map((mode) => ({
        ...mode,
        modeTags: [...mode.modeTags ?? []],
    }));
}
function runInBackground(action, onError) {
    action().catch(onError);
}
function getConfiguredRooms(config) {
    const seenIds = new Set();
    const seenNames = new Set();
    const rooms = [];
    for (const room of config.rooms ?? []) {
        const name = room.name?.trim();
        const normalizedName = (name ?? '').toLocaleLowerCase();
        if (!name
            || !Number.isInteger(room.segmentId)
            || room.segmentId <= 0
            || seenIds.has(room.segmentId)
            || seenNames.has(normalizedName)) {
            continue;
        }
        seenIds.add(room.segmentId);
        seenNames.add(normalizedName);
        rooms.push({ segmentId: room.segmentId, name });
    }
    return rooms;
}
function buildServiceAreaCluster(rooms) {
    if (!rooms.length) {
        return undefined;
    }
    return {
        supportedMaps: [
            {
                mapId: DEFAULT_MAP_ID,
                name: 'Xiaomi X20+ Map',
            },
        ],
        supportedAreas: rooms.map((room) => ({
            areaId: room.segmentId,
            mapId: DEFAULT_MAP_ID,
            areaInfo: {
                locationInfo: {
                    locationName: room.name,
                    floorNumber: null,
                    areaType: null,
                },
                landmarkInfo: null,
            },
        })),
        selectedAreas: [],
        currentArea: null,
        estimatedEndTime: null,
        progress: [],
    };
}
class MatterVacuumBridge {
    constructor(config, client, api, log, cachedAccessories) {
        this.config = config;
        this.client = client;
        this.api = api;
        this.log = log;
        this.cachedAccessories = cachedAccessories;
        /** UUID of the registered Matter accessory — stored so we can push updates */
        this.uuid = null;
        this.accessory = null;
        this.lastStateSummary = null;
        this.lastState = null;
        this.endpointNotReadyLogged = false;
        this.liveUpdateErrorLogged = false;
        this.confirmationTimers = new Set();
        this.model = 'Xiaomi X20+';
    }
    /**
     * Register the device with Homebridge's Matter API.
     * Call this after api.matter is confirmed available.
     */
    async start() {
        const matter = this.api.matter; // safe: caller has gated on isMatterEnabled()
        const { name, ip } = this.config;
        const rooms = getConfiguredRooms(this.config);
        const serviceAreaCluster = buildServiceAreaCluster(rooms);
        const stableDeviceId = this.client.getStableId();
        this.uuid = matter.uuid.generate(`xiaomi-x20-${stableDeviceId}`);
        const cachedAccessory = this.cachedAccessories.get(this.uuid);
        if (cachedAccessory) {
            this.log.info(`[Matter] Reusing cached accessory for "${name}" (${this.uuid})`);
        }
        else {
            this.log.info(`[Matter] Creating new accessory for "${name}" (${this.uuid})`);
        }
        const accessory = {
            // ── Identity ───────────────────────────────────────────────────────────
            UUID: this.uuid,
            displayName: name,
            deviceType: matter.deviceTypes.RoboticVacuumCleaner,
            serialNumber: stableDeviceId,
            manufacturer: 'Xiaomi',
            model: this.model,
            firmwareRevision: settings_1.PLUGIN_VERSION,
            context: {
                ...(cachedAccessory?.context ?? {}),
                ip,
                name,
                model: this.model,
            },
            // ── Initial cluster state ──────────────────────────────────────────────
            // Homebridge persists and restores this after first creation.
            clusters: {
                rvcRunMode: {
                    supportedModes: cloneModes(SUPPORTED_RUN_MODES),
                    currentMode: RUN_MODE_IDLE,
                },
                rvcCleanMode: {
                    supportedModes: cloneModes(SUPPORTED_CLEAN_MODES),
                    currentMode: CLEAN_MODE_BALANCED,
                },
                rvcOperationalState: {
                    phaseList: null,
                    currentPhase: null,
                    operationalStateList: OPERATIONAL_STATE_LIST,
                    operationalState: OP_STATE_STOPPED,
                    operationalError: { errorStateId: OP_ERROR_NONE },
                },
                powerSource: {
                    batChargeState: BATTERY_CHARGE_STATE_UNKNOWN,
                    status: 1, // 1 = Active
                },
                ...(serviceAreaCluster ? { serviceArea: serviceAreaCluster } : {}),
            },
            // ── Command handlers ───────────────────────────────────────────────────
            // Homebridge calls these when a Matter controller sends a command.
            handlers: {
                rvcRunMode: {
                    changeToMode: async ({ newMode }) => {
                        try {
                            if (newMode === RUN_MODE_CLEANING) {
                                const selectedRooms = this.getSelectedRoomSegmentIds();
                                if (selectedRooms.length) {
                                    this.log.info(`[Matter] "${name}" → start selected room(s): ${selectedRooms.join(', ')}`);
                                    await this.client.cleanSegments(selectedRooms);
                                    this.verifyCleaningStarted('room cleaning');
                                }
                                else {
                                    this.log.info(`[Matter] "${name}" → start whole-home cleaning`);
                                    await this.client.startCleaning();
                                    this.verifyCleaningStarted('whole-home cleaning');
                                }
                            }
                            else {
                                this.log.info(`[Matter] "${name}" → stop/pause cleaning`);
                                await this.client.pauseCleaning();
                            }
                        }
                        catch (err) {
                            this.log.error(`[Matter] "${name}" rvcRunMode changeToMode error: ${err}`);
                            throw err;
                        }
                    },
                },
                rvcCleanMode: {
                    changeToMode: async ({ newMode }) => {
                        const preset = CLEAN_MODE_PRESETS[newMode] ?? { fanPercent: 50 };
                        try {
                            this.log.debug(`[Matter] "${name}" → mode=${newMode}, fan=${preset.fanPercent}%, cleanMode=${preset.cleanMode ?? 'unchanged'}, water=${preset.waterLevel ?? 'unchanged'}`);
                            if (preset.cleanMode) {
                                await this.client.setCleanMode(preset.cleanMode);
                            }
                            if (preset.waterLevel) {
                                await this.client.setWaterLevel(preset.waterLevel);
                            }
                            await this.client.setFanSpeed(preset.fanPercent);
                        }
                        catch (err) {
                            this.log.error(`[Matter] "${name}" rvcCleanMode changeToMode error: ${err}`);
                            throw err;
                        }
                    },
                },
                rvcOperationalState: {
                    pause: async () => {
                        try {
                            this.log.info(`[Matter] "${name}" → pause`);
                            await this.client.pauseCleaning();
                        }
                        catch (err) {
                            this.log.error(`[Matter] "${name}" pause error: ${err}`);
                            throw err;
                        }
                    },
                    resume: async () => {
                        try {
                            this.log.info(`[Matter] "${name}" → resume`);
                            await this.client.startCleaning();
                            this.verifyCleaningStarted('resume');
                        }
                        catch (err) {
                            this.log.error(`[Matter] "${name}" resume error: ${err}`);
                            throw err;
                        }
                    },
                    goHome: async () => {
                        try {
                            this.log.info(`[Matter] "${name}" → go home`);
                            await this.client.returnToDock();
                        }
                        catch (err) {
                            this.log.error(`[Matter] "${name}" goHome error: ${err}`);
                            throw err;
                        }
                    },
                },
                ...(serviceAreaCluster ? {
                    serviceArea: {
                        selectAreas: async ({ newAreas }) => {
                            try {
                                const segmentIds = this.getValidRoomSegmentIds(newAreas);
                                if (segmentIds.length !== newAreas.length) {
                                    throw new Error('Matter requested an unknown X20+ room ID');
                                }
                                this.log.info(segmentIds.length
                                    ? `[Matter] "${name}" → selected room(s): ${segmentIds.join(', ')}`
                                    : `[Matter] "${name}" → cleared selected rooms`);
                                this.applySelectedRooms(segmentIds);
                            }
                            catch (err) {
                                this.log.error(`[Matter] "${name}" serviceArea selectAreas error: ${err}`);
                                throw err;
                            }
                        },
                    },
                } : {}),
            },
        };
        this.accessory = accessory;
        this.log.info(`[Matter] Registering "${name}" as native RoboticVacuumCleaner: manufacturer=${accessory.manufacturer}, model=${accessory.model}, firmware=${accessory.firmwareRevision}, serial=${accessory.serialNumber}, uuid=${accessory.UUID}`);
        if (rooms.length) {
            this.log.info(`[Matter] "${name}" room selection enabled for ${rooms.length} configured room(s): ${rooms.map((room) => `${room.name}=${room.segmentId}`).join(', ')}`);
        }
        if (cachedAccessory) {
            await matter.updatePlatformAccessories([accessory]);
        }
        else {
            await matter.registerPlatformAccessories(settings_1.PLUGIN_NAME, settings_1.PLATFORM_NAME, [
                accessory,
            ]);
        }
        this.log.info(`[Matter] "${name}" registration request accepted by Homebridge Matter API.`);
    }
    async updateModel(model) {
        const normalizedModel = normalizeModel(model);
        if (normalizedModel === this.model) {
            return;
        }
        this.model = normalizedModel;
        if (!this.accessory) {
            return;
        }
        this.accessory.model = normalizedModel;
        this.accessory.firmwareRevision = settings_1.PLUGIN_VERSION;
        this.accessory.context = {
            ...this.accessory.context,
            model: normalizedModel,
            firmwareRevision: settings_1.PLUGIN_VERSION,
        };
        try {
            await this.api.matter?.updatePlatformAccessories([this.accessory]);
            this.log.info(`[Matter] "${this.config.name}" model updated from miio: ${normalizedModel}`);
        }
        catch (err) {
            this.log.warn(`[Matter] Failed to update model for "${this.config.name}": ${err}`);
        }
    }
    /**
     * Push the latest device state into the Matter clusters.
     * Call this from your poll loop whenever the Roborock state changes.
     */
    async updateState(state) {
        if (!this.uuid || !this.accessory)
            return; // not registered yet
        const matter = this.api.matter;
        const stateSummary = `status=${state.status}, fan=${state.fanSpeed}%, charging=${state.chargingState}, error=${state.errorCode}`;
        const stateDetails = `${stateSummary}, battery=${state.batteryLevel}%, cleanTime=${state.cleanTime}s, cleanArea=${state.cleanArea}`;
        this.lastState = state;
        this.accessory.clusters = {
            ...this.accessory.clusters,
            rvcRunMode: {
                ...this.accessory.clusters?.rvcRunMode,
                supportedModes: cloneModes(SUPPORTED_RUN_MODES),
                currentMode: isCleaningRunMode(state) ? RUN_MODE_CLEANING : RUN_MODE_IDLE,
            },
            rvcCleanMode: {
                ...this.accessory.clusters?.rvcCleanMode,
                supportedModes: cloneModes(SUPPORTED_CLEAN_MODES),
                currentMode: stateToCleanMode(state),
            },
            rvcOperationalState: {
                ...this.accessory.clusters?.rvcOperationalState,
                operationalState: operationalStateFor(state),
                operationalError: roborockErrorToMatterError(state),
            },
            powerSource: {
                ...this.accessory.clusters?.powerSource,
                batPercentRemaining: Math.max(0, Math.min(200, state.batteryLevel * 2)),
                batChargeState: batteryChargeStateFor(state),
            },
            ...(this.accessory.clusters?.serviceArea ? {
                serviceArea: {
                    ...this.accessory.clusters.serviceArea,
                    currentArea: null,
                },
            } : {}),
        };
        const externalServer = this.getExternalMatterServer();
        if (!externalServer) {
            if (!this.endpointNotReadyLogged) {
                this.log.debug(`[Matter] "${this.config.name}" external endpoint is not ready for live state updates yet; will retry on the next poll.`);
                this.endpointNotReadyLogged = true;
            }
            return;
        }
        runInBackground(() => this.pushLiveState(externalServer, state), (err) => {
            if (!this.liveUpdateErrorLogged) {
                this.log.warn(`[Matter] "${this.config.name}" live state update failed: ${err}`);
                this.liveUpdateErrorLogged = true;
            }
            else {
                this.log.debug(`[Matter] "${this.config.name}" live state update still failing: ${err}`);
            }
        });
        if (stateSummary !== this.lastStateSummary) {
            this.log.info(`[Matter] "${this.config.name}" state updated: ${stateDetails}`);
            this.lastStateSummary = stateSummary;
        }
        else {
            this.log.debug(`[Matter] "${this.config.name}" state unchanged`);
        }
    }
    getExternalMatterServer() {
        if (!this.uuid) {
            return undefined;
        }
        return this.api._matterManager?.getExternalServer?.(this.uuid);
    }
    async pushLiveState(externalServer, state) {
        if (!this.uuid) {
            return;
        }
        const matter = this.api.matter;
        await externalServer.updateAccessoryState(this.uuid, matter.clusterNames.RvcCleanMode, { currentMode: stateToCleanMode(state) });
        await externalServer.updateAccessoryState(this.uuid, matter.clusterNames.RvcCleanMode, { currentMode: fanSpeedToCleanMode(state.fanSpeed) });
        await externalServer.updateAccessoryState(this.uuid, matter.clusterNames.RvcOperationalState, {
            operationalState: operationalStateFor(state),
            operationalError: roborockErrorToMatterError(state),
        });
        await externalServer.updateAccessoryState(this.uuid, matter.clusterNames.PowerSource, {
            batPercentRemaining: Math.max(0, Math.min(200, state.batteryLevel * 2)),
            batChargeState: batteryChargeStateFor(state),
        });
        if (this.accessory?.clusters?.serviceArea) {
            await externalServer.updateAccessoryState(this.uuid, matter.clusterNames.ServiceArea, {
                selectedAreas: this.accessory.clusters.serviceArea.selectedAreas ?? [],
                currentArea: null,
            });
        }
        this.liveUpdateErrorLogged = false;
    }
    verifyCleaningStarted(label) {
        [2500, 6000].forEach((delay, index, delays) => {
            const timer = setTimeout(async () => {
                this.confirmationTimers.delete(timer);
                try {
                    const state = await this.client.getState();
                    await this.updateState(state);
                    if (index === delays.length - 1 && !isCleaningRunMode(state)) {
                        this.log.warn(`[Matter] "${this.config.name}" accepted ${label}, but the X20+ still reports ${state.status} (raw ${state.rawStatus})`);
                    }
                }
                catch (err) {
                    this.log.debug(`[Matter] "${this.config.name}" could not confirm ${label}: ${err}`);
                }
            }, delay);
            this.confirmationTimers.add(timer);
        });
    }
    getValidRoomSegmentIds(areaIds) {
        const configuredSegmentIds = new Set(getConfiguredRooms(this.config).map((room) => room.segmentId));
        return areaIds.filter((areaId) => configuredSegmentIds.has(areaId));
    }
    applySelectedRooms(segmentIds) {
        if (!this.accessory?.clusters?.serviceArea) {
            return;
        }
        this.accessory.clusters = {
            ...this.accessory.clusters,
            serviceArea: {
                ...this.accessory.clusters.serviceArea,
                selectedAreas: segmentIds,
                currentArea: null,
            },
        };
    }
    getSelectedRoomSegmentIds() {
        const selectedAreas = this.accessory?.clusters?.serviceArea?.selectedAreas;
        if (!Array.isArray(selectedAreas) || selectedAreas.length === 0) {
            return [];
        }
        return this.getValidRoomSegmentIds(selectedAreas);
    }
    /**
     * Stop runtime work owned by this bridge.
     *
     * Do not unregister here: unregistering would remove the Matter accessory and
     * its commissioning state from Homebridge's cache on every shutdown.
     */
    async stop() {
        for (const timer of this.confirmationTimers)
            clearTimeout(timer);
        this.confirmationTimers.clear();
        this.uuid = null;
    }
    async unregister() {
        if (!this.uuid || !this.accessory)
            return;
        try {
            const matter = this.api.matter;
            await matter.unregisterPlatformAccessories(settings_1.PLUGIN_NAME, settings_1.PLATFORM_NAME, [
                this.accessory,
            ]);
            this.log.debug(`[Matter] "${this.config.name}" unregistered`);
        }
        catch (err) {
            this.log.warn(`[Matter] unregister failed for "${this.config.name}": ${err}`);
        }
        this.uuid = null;
        this.accessory = null;
    }
}
exports.MatterVacuumBridge = MatterVacuumBridge;
//# sourceMappingURL=matterBridge.js.map