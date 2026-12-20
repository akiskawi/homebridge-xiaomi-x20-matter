"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.RoborockClient = exports.X20_CLEAN_SET = void 0;
exports.mapX20Status = mapX20Status;
exports.mapX20ChargingState = mapX20ChargingState;
exports.buildX20ActionPayload = buildX20ActionPayload;
exports.buildX20AreaCleanPayload = buildX20AreaCleanPayload;
exports.x20FanModeToPercent = x20FanModeToPercent;
exports.percentToX20FanMode = percentToX20FanMode;
exports.roomIdsFromTimerClean = roomIdsFromTimerClean;
const miotProtocol_1 = require("./miotProtocol");
const EXPECTED_MODEL = 'xiaomi.vacuum.c102gl';
const REQUEST_DID = 'homebridge-x20';
const AREA_CLEAN_WORK_MODE = 18;
exports.X20_CLEAN_SET = {
    sweepAndMop: 198656,
    mopOnly: 198657,
    sweepOnly: 198658,
    sweepThenMop: 198659,
};
const STATE_PROPERTIES = {
    status: { siid: 2, piid: 1 },
    fault: { siid: 2, piid: 2 },
    fanMode: { siid: 2, piid: 3 },
    battery: { siid: 3, piid: 1 },
    charging: { siid: 3, piid: 2 },
    cleanTime: { siid: 4, piid: 2 },
    cleanArea: { siid: 4, piid: 3 },
    workMode: { siid: 4, piid: 1 },
    taskStatus: { siid: 4, piid: 7 },
    cleanSet: { siid: 4, piid: 23 },
    waterLevel: { siid: 4, piid: 5 },
};
/** Map the official xiaomi.vacuum.c102gl status enum to Matter states. */
function mapX20Status(status) {
    switch (status) {
        case 1: // Sweeping
        case 7: // Mopping
        case 12: // Sweeping and mopping
        case 23: // Remote clean
            return 'cleaning';
        case 3: // Paused
        case 21: // Washing mop paused
            return 'paused';
        case 4: // Error
            return 'error';
        case 5: // Go charging
        case 10: // Go washing
            return 'returning';
        case 6: // Charging
        case 13: // Charging completed
            return 'docked';
        case 8: // Drying
        case 9: // Washing
        case 11: // Building map
        case 19: // Water inspecting
        case 22: // Dust collecting
            return 'servicing';
        case 2: // Idle
        case 14: // Upgrading
            return 'idle';
        default:
            return undefined;
    }
}
function mapX20ChargingState(state) {
    if (state === 1)
        return 'charging';
    if (state === 2 || state === 5)
        return 'notCharging';
    if (state === 3)
        return 'full';
    return 'unknown';
}
function buildX20ActionPayload(siid, aiid, input = []) {
    return { did: `call-${siid}-${aiid}`, siid, aiid, in: input };
}
/**
 * Build the X20+ room-cleaning action used by Xiaomi's own c102gl plugin.
 *
 * Although the public MIoT spec advertises vacuum action 2.3, current X20+
 * firmware acknowledges that action without starting. The official app uses
 * vacuum-extend action 4.1 with work mode 18 and a JSON selection instead.
 */
function buildX20AreaCleanPayload(segmentIds, cleaningMode, mopMode) {
    const ids = [...new Set(segmentIds)]
        .filter((id) => Number.isInteger(id) && id > 0)
        .sort((a, b) => a - b);
    if (!ids.length)
        throw new Error('No valid X20+ room IDs were selected');
    if (!Number.isInteger(cleaningMode) || cleaningMode < 0 || cleaningMode > 3) {
        throw new Error('X20+ returned an invalid cleaning mode');
    }
    if (!Number.isInteger(mopMode) || mopMode < 1 || mopMode > 3) {
        throw new Error('X20+ returned an invalid mop mode');
    }
    const selects = ids.map((id) => [id, 1, cleaningMode, mopMode, 1]);
    return buildX20ActionPayload(4, 1, [
        { piid: 1, value: AREA_CLEAN_WORK_MODE },
        { piid: 10, value: JSON.stringify({ selects }) },
    ]);
}
function x20FanModeToPercent(mode) {
    return [25, 50, 75, 100][mode] ?? 50;
}
function percentToX20FanMode(percent) {
    if (percent <= 25)
        return 0;
    if (percent <= 50)
        return 1;
    if (percent <= 75)
        return 2;
    return 3;
}
/** Extract room IDs from the X20+ timer-clean property without cloud access. */
function roomIdsFromTimerClean(value) {
    if (typeof value !== 'string' || !value.trim())
        return [];
    const ids = new Set();
    for (const schedule of value.split(';')) {
        const parts = schedule.split('-');
        const roomList = parts.length >= 9 ? parts[8] : '';
        for (const candidate of roomList.split(',')) {
            const id = Number(candidate.trim());
            if (Number.isInteger(id) && id > 0)
                ids.add(id);
        }
    }
    return [...ids].sort((a, b) => a - b);
}
function numeric(value, label) {
    const number = Number(value);
    if (!Number.isFinite(number)) {
        throw new Error(`X20+ returned an invalid ${label} value`);
    }
    return number;
}
/**
 * X20+-specific local MIoT client. The historic class name is kept to minimize
 * changes in the upstream Matter bridge, but no Roborock RPC is used.
 */
class RoborockClient {
    constructor(ip, token, log) {
        this.ip = ip;
        this.log = log;
        this.model = EXPECTED_MODEL;
        this.connected = false;
        this.lastState = null;
        this.lastUnknownStatus = null;
        this.operationQueue = Promise.resolve();
        this.commandQueue = Promise.resolve();
        this.protocol = new miotProtocol_1.MiotProtocol(ip, token, log);
    }
    async connect() {
        if (this.connected && this.protocol.isReady())
            return;
        this.log.info(`[X20 ${this.ip}] Connecting directly over LAN MIoT`);
        try {
            await this.protocol.connect();
            const info = await this.call('miIO.info', []);
            this.model = typeof info.model === 'string' ? info.model : EXPECTED_MODEL;
            if (this.model !== EXPECTED_MODEL) {
                throw new Error(`Unsupported model ${this.model}; this build only supports ${EXPECTED_MODEL}`);
            }
            this.connected = true;
            this.log.info(`[X20 ${this.ip}] Connected locally (${this.model})`);
        }
        catch (error) {
            this.connected = false;
            throw error;
        }
    }
    isConnected() {
        return this.connected && this.protocol.isReady();
    }
    getModel() {
        return this.model;
    }
    getStableId() {
        const deviceId = this.protocol.getDeviceId();
        return deviceId === null ? this.ip.replace(/\./g, '-') : String(deviceId);
    }
    async getState() {
        const refs = Object.values(STATE_PROPERTIES);
        const results = await this.getProperties(refs);
        const value = (siid, piid, label) => {
            const result = results.find((item) => item.siid === siid && item.piid === piid);
            if (!result || result.code !== 0) {
                this.log.debug(`[X20 ${this.ip}] Preserving previous ${label}; read code ${result?.code ?? 'missing'}`);
                return undefined;
            }
            return numeric(result.value, label);
        };
        const required = (current, previous, label) => {
            if (current !== undefined)
                return current;
            if (previous !== undefined)
                return previous;
            throw new Error(`X20+ has no valid ${label} value yet`);
        };
        const rawStatus = required(value(2, 1, 'status'), this.lastState?.rawStatus, 'status');
        const mappedStatus = mapX20Status(rawStatus);
        if (!mappedStatus && this.lastUnknownStatus !== rawStatus) {
            this.log.warn(`[X20 ${this.ip}] Unknown status ${rawStatus}; preserving the previous Matter state`);
            this.lastUnknownStatus = rawStatus;
        }
        const rawFanMode = value(2, 3, 'fan mode');
        const rawCharging = value(3, 2, 'charging state');
        const cleanTimeMinutes = value(4, 2, 'cleaning time');
        const workMode = value(4, 1, 'work mode');
        const taskStatus = value(4, 7, 'task status');
        const cleanSet = value(4, 23, 'clean set');
        const waterLevel = value(4, 5, 'water level');
        const state = {
            status: mappedStatus ?? this.lastState?.status ?? 'idle',
            batteryLevel: Math.max(0, Math.min(100, required(value(3, 1, 'battery'), this.lastState?.batteryLevel, 'battery'))),
            fanSpeed: rawFanMode === undefined
                ? required(undefined, this.lastState?.fanSpeed, 'fan mode')
                : x20FanModeToPercent(rawFanMode),
            errorCode: required(value(2, 2, 'fault'), this.lastState?.errorCode, 'fault'),
            cleanTime: cleanTimeMinutes !== undefined
                ? cleanTimeMinutes * 60
                : required(undefined, this.lastState?.cleanTime, 'cleaning time'),
            cleanArea: required(value(4, 3, 'cleaning area'), this.lastState?.cleanArea, 'cleaning area'),
            chargingState: rawCharging === undefined
                ? this.lastState?.chargingState ?? 'unknown'
                : mapX20ChargingState(rawCharging),
            rawStatus,
            workMode: workMode ?? this.lastState?.workMode,
            taskStatus: taskStatus ?? this.lastState?.taskStatus,
            cleanSet: cleanSet ?? this.lastState?.cleanSet,
            waterLevel: waterLevel ?? this.lastState?.waterLevel,
        };
        this.lastState = state;
        this.log.debug(`[X20 ${this.ip}] status=${state.status} (raw ${rawStatus}), battery=${state.batteryLevel}%, fan=${state.fanSpeed}%, charging=${state.chargingState}, fault=${state.errorCode}`);
        return state;
    }
    async startCleaning() {
        await this.queueCommand(() => this.action(2, 1));
        this.log.info(`[X20 ${this.ip}] Started whole-home cleaning over LAN`);
    }
    async pauseCleaning() {
        await this.queueCommand(() => this.action(2, 2));
        this.log.info(`[X20 ${this.ip}] Paused/stopped cleaning over LAN`);
    }
    async returnToDock() {
        await this.queueCommand(() => this.action(3, 1));
        this.log.info(`[X20 ${this.ip}] Returning to dock over LAN`);
    }
    async setFanSpeed(speedPercent) {
        const mode = percentToX20FanMode(speedPercent);
        await this.queueCommand(async () => {
            const results = await this.call('set_properties', [
                { did: REQUEST_DID, siid: 2, piid: 3, value: mode },
            ]);
            this.assertResults(results, 'set fan mode');
        });
        this.log.debug(`[X20 ${this.ip}] Fan mode set to ${mode} over LAN`);
    }
    async setCleanMode(mode) {
        const value = exports.X20_CLEAN_SET[mode];
        await this.queueCommand(async () => {
            const results = await this.call('set_properties', [
                { did: REQUEST_DID, siid: 4, piid: 23, value },
            ]);
            this.assertResults(results, `set clean mode (${mode})`);
        });
        this.log.info(`[X20 ${this.ip}] Clean mode set to ${mode} (${value}) over LAN`);
    }
    async setWaterLevel(level) {
        await this.queueCommand(async () => {
            const results = await this.call('set_properties', [
                { did: REQUEST_DID, siid: 4, piid: 5, value: level },
            ]);
            this.assertResults(results, `set water level (${level})`);
        });
        this.log.info(`[X20 ${this.ip}] Water level set to ${level} over LAN`);
    }
    async cleanSegments(segmentIds) {
        const ids = [...new Set(segmentIds)]
            .filter((id) => Number.isInteger(id) && id > 0)
            .sort((a, b) => a - b);
        if (!ids.length)
            throw new Error('No valid X20+ room IDs were selected');
        await this.queueCommand(async () => {
            const { cleaningMode, mopMode } = await this.getAreaCleaningSettings();
            await this.sendAction(buildX20AreaCleanPayload(ids, cleaningMode, mopMode), 'start selected-room cleaning');
        });
        this.log.info(`[X20 ${this.ip}] Started room cleaning for ${ids.join(', ')}`);
    }
    async getRoomMapping() {
        try {
            const [schedule] = await this.getProperties([{ siid: 8, piid: 2 }]);
            if (!schedule || schedule.code !== 0)
                return [];
            const ids = roomIdsFromTimerClean(schedule.value);
            const rooms = ids.map((segmentId) => ({
                segmentId,
                name: `Room ${segmentId}`,
            }));
            this.log.info(rooms.length
                ? `[X20 ${this.ip}] Discovered ${rooms.length} room ID(s) from local schedules: ${ids.join(', ')}`
                : `[X20 ${this.ip}] No room IDs were present in local schedules`);
            return rooms;
        }
        catch (error) {
            this.log.debug(`[X20 ${this.ip}] LAN room discovery unavailable: ${error}`);
            return [];
        }
    }
    async findRobot() {
        await this.action(7, 1);
    }
    destroy() {
        this.connected = false;
        this.protocol.destroy();
    }
    async getProperties(refs) {
        const results = [];
        for (let offset = 0; offset < refs.length; offset += 10) {
            const params = refs
                .slice(offset, offset + 10)
                .map(({ siid, piid }) => ({ did: REQUEST_DID, siid, piid }));
            const batch = await this.call('get_properties', params);
            if (!Array.isArray(batch)) {
                throw new Error('X20+ returned an invalid get_properties response');
            }
            results.push(...batch);
        }
        return results;
    }
    async action(siid, aiid, input = []) {
        await this.sendAction(buildX20ActionPayload(siid, aiid, input), `action ${siid}.${aiid}`);
    }
    async sendAction(payload, operation) {
        const result = await this.call('action', payload);
        this.assertResults(Array.isArray(result) ? result : [result], operation);
    }
    async getAreaCleaningSettings() {
        const results = await this.getProperties([
            { siid: 4, piid: 4 },
            { siid: 4, piid: 5 },
        ]);
        const readMode = (piid, minimum, maximum, label) => {
            const result = results.find((item) => item.siid === 4 && item.piid === piid);
            if (!result || result.code !== 0) {
                throw new Error(`X20+ could not read ${label} (code ${result?.code ?? 'missing'})`);
            }
            const value = Number(result.value);
            if (!Number.isInteger(value) || value < minimum || value > maximum) {
                throw new Error(`X20+ returned an invalid ${label}`);
            }
            return value;
        };
        return {
            cleaningMode: readMode(4, 0, 3, 'cleaning mode'),
            mopMode: readMode(5, 1, 3, 'mop mode'),
        };
    }
    assertResults(results, operation) {
        if (!Array.isArray(results) || !results.length) {
            throw new Error(`X20+ returned no result for ${operation}`);
        }
        const failed = results.find((result) => typeof result.code !== 'number' || result.code !== 0);
        if (failed) {
            throw new Error(`X20+ rejected ${operation} (code ${failed.code ?? 'missing'})`);
        }
    }
    queueCommand(operation) {
        const queued = this.commandQueue.then(operation, operation);
        this.commandQueue = queued.then(() => undefined, () => undefined);
        return queued;
    }
    async call(method, params) {
        const operation = this.operationQueue.then(() => this.protocol.call(method, params), () => this.protocol.call(method, params));
        this.operationQueue = operation.then(() => undefined, () => undefined);
        try {
            const result = await operation;
            this.connected = true;
            return result;
        }
        catch (error) {
            this.connected = false;
            throw error;
        }
    }
}
exports.RoborockClient = RoborockClient;
//# sourceMappingURL=roborockClient.js.map