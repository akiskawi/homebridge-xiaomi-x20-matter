import type { Logger } from 'homebridge';
import { MiotProtocol } from './miotProtocol';

const EXPECTED_MODEL = 'xiaomi.vacuum.c102gl';
const REQUEST_DID = 'homebridge-x20';
const AREA_CLEAN_WORK_MODE = 18;

export const X20_CLEAN_SET = {
  sweepAndMop: 198656,
  mopOnly: 198657,
  sweepOnly: 198658,
  sweepThenMop: 198659,
} as const;

export type X20CleanMode = keyof typeof X20_CLEAN_SET;

export type RoborockStatus =
  | 'cleaning'
  | 'servicing'
  | 'returning'
  | 'docked'
  | 'paused'
  | 'idle'
  | 'error';

export type ChargingState =
  | 'charging'
  | 'notCharging'
  | 'full'
  | 'unknown';

export interface RoborockState {
  status: RoborockStatus;
  batteryLevel: number;
  fanSpeed: number;
  errorCode: number;
  cleanArea: number;
  cleanTime: number;
  chargingState: ChargingState;
  rawStatus: number;
  workMode?: number;
  taskStatus?: number;
  cleanSet?: number;
  waterLevel?: number;
}

export interface RoborockRoom {
  name: string;
  segmentId: number;
}

interface MiotPropertyRequest {
  did: string;
  siid: number;
  piid: number;
}

interface MiotPropertyResult extends MiotPropertyRequest {
  code: number;
  value?: unknown;
}

interface MiotActionResult {
  code?: number;
}

export interface MiotActionPayload {
  did: string;
  siid: number;
  aiid: number;
  in: Array<{ piid: number; value: unknown }>;
}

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
} as const;

/** Map the official xiaomi.vacuum.c102gl status enum to Matter states. */
export function mapX20Status(status: number): RoborockStatus | undefined {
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

export function mapX20ChargingState(state: number): ChargingState {
  if (state === 1) return 'charging';
  if (state === 2 || state === 5) return 'notCharging';
  if (state === 3) return 'full';
  return 'unknown';
}

export function buildX20ActionPayload(
  siid: number,
  aiid: number,
  input: Array<{ piid: number; value: unknown }> = [],
): MiotActionPayload {
  return { did: `call-${siid}-${aiid}`, siid, aiid, in: input };
}

/**
 * Build the X20+ room-cleaning action used by Xiaomi's own c102gl plugin.
 *
 * Although the public MIoT spec advertises vacuum action 2.3, current X20+
 * firmware acknowledges that action without starting. The official app uses
 * vacuum-extend action 4.1 with work mode 18 and a JSON selection instead.
 */
export function buildX20AreaCleanPayload(
  segmentIds: number[],
  cleaningMode: number,
  mopMode: number,
): MiotActionPayload {
  const ids = [...new Set(segmentIds)]
    .filter((id) => Number.isInteger(id) && id > 0)
    .sort((a, b) => a - b);
  if (!ids.length) throw new Error('No valid X20+ room IDs were selected');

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

export function x20FanModeToPercent(mode: number): number {
  return [25, 50, 75, 100][mode] ?? 50;
}

export function percentToX20FanMode(percent: number): 0 | 1 | 2 | 3 {
  if (percent <= 25) return 0;
  if (percent <= 50) return 1;
  if (percent <= 75) return 2;
  return 3;
}

/** Extract room IDs from the X20+ timer-clean property without cloud access. */
export function roomIdsFromTimerClean(value: unknown): number[] {
  if (typeof value !== 'string' || !value.trim()) return [];

  const ids = new Set<number>();
  for (const schedule of value.split(';')) {
    const parts = schedule.split('-');
    const roomList = parts.length >= 9 ? parts[8] : '';
    for (const candidate of roomList.split(',')) {
      const id = Number(candidate.trim());
      if (Number.isInteger(id) && id > 0) ids.add(id);
    }
  }
  return [...ids].sort((a, b) => a - b);
}

function numeric(value: unknown, label: string): number {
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
export class RoborockClient {
  private readonly protocol: MiotProtocol;
  private model = EXPECTED_MODEL;
  private connected = false;
  private lastState: RoborockState | null = null;
  private lastUnknownStatus: number | null = null;
  private operationQueue: Promise<void> = Promise.resolve();
  private commandQueue: Promise<void> = Promise.resolve();

  constructor(
    private readonly ip: string,
    token: string,
    private readonly log: Logger,
  ) {
    this.protocol = new MiotProtocol(ip, token, log);
  }

  async connect(): Promise<void> {
    if (this.connected && this.protocol.isReady()) return;
    this.log.info(`[X20 ${this.ip}] Connecting directly over LAN MIoT`);

    try {
      await this.protocol.connect();
      const info = await this.call<import('./miotProtocol').MiioInfo>('miIO.info', []);
      this.model = typeof info.model === 'string' ? info.model : EXPECTED_MODEL;
      if (this.model !== EXPECTED_MODEL) {
        throw new Error(
          `Unsupported model ${this.model}; this build only supports ${EXPECTED_MODEL}`,
        );
      }
      this.connected = true;
      this.log.info(`[X20 ${this.ip}] Connected locally (${this.model})`);
    } catch (error) {
      this.connected = false;
      throw error;
    }
  }

  isConnected(): boolean {
    return this.connected && this.protocol.isReady();
  }

  getModel(): string {
    return this.model;
  }

  getStableId(): string {
    const deviceId = this.protocol.getDeviceId();
    return deviceId === null ? this.ip.replace(/\./g, '-') : String(deviceId);
  }

  async getState(): Promise<RoborockState> {
    const refs = Object.values(STATE_PROPERTIES);
    const results = await this.getProperties(refs);
    const value = (siid: number, piid: number, label: string): number | undefined => {
      const result = results.find((item) => item.siid === siid && item.piid === piid);
      if (!result || result.code !== 0) {
        this.log.debug(
          `[X20 ${this.ip}] Preserving previous ${label}; read code ${result?.code ?? 'missing'}`,
        );
        return undefined;
      }
      return numeric(result.value, label);
    };

    const required = (
      current: number | undefined,
      previous: number | undefined,
      label: string,
    ): number => {
      if (current !== undefined) return current;
      if (previous !== undefined) return previous;
      throw new Error(`X20+ has no valid ${label} value yet`);
    };

    const rawStatus = required(
      value(2, 1, 'status'),
      this.lastState?.rawStatus,
      'status',
    );
    const mappedStatus = mapX20Status(rawStatus);
    if (!mappedStatus && this.lastUnknownStatus !== rawStatus) {
      this.log.warn(
        `[X20 ${this.ip}] Unknown status ${rawStatus}; preserving the previous Matter state`,
      );
      this.lastUnknownStatus = rawStatus;
    }

    const rawFanMode = value(2, 3, 'fan mode');
    const rawCharging = value(3, 2, 'charging state');
    const cleanTimeMinutes = value(4, 2, 'cleaning time');
    const workMode = value(4, 1, 'work mode');
    const taskStatus = value(4, 7, 'task status');
    const cleanSet = value(4, 23, 'clean set');
    const waterLevel = value(4, 5, 'water level');  
    const state: RoborockState = {
      status: mappedStatus ?? this.lastState?.status ?? 'idle',
      batteryLevel: Math.max(0, Math.min(100, required(
        value(3, 1, 'battery'),
        this.lastState?.batteryLevel,
        'battery',
      ))),
      fanSpeed: rawFanMode === undefined
        ? required(undefined, this.lastState?.fanSpeed, 'fan mode')
        : x20FanModeToPercent(rawFanMode),
      errorCode: required(
        value(2, 2, 'fault'),
        this.lastState?.errorCode,
        'fault',
      ),
      cleanTime: cleanTimeMinutes !== undefined
        ? cleanTimeMinutes * 60
        : required(undefined, this.lastState?.cleanTime, 'cleaning time'),
      cleanArea: required(
        value(4, 3, 'cleaning area'),
        this.lastState?.cleanArea,
        'cleaning area',
      ),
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
    this.log.debug(
      `[X20 ${this.ip}] status=${state.status} (raw ${rawStatus}), battery=${state.batteryLevel}%, fan=${state.fanSpeed}%, charging=${state.chargingState}, fault=${state.errorCode}`,
    );
    return state;
  }

  async startCleaning(): Promise<void> {
    await this.queueCommand(() => this.action(2, 1));
    this.log.info(`[X20 ${this.ip}] Started whole-home cleaning over LAN`);
  }

  async pauseCleaning(): Promise<void> {
    await this.queueCommand(() => this.action(2, 2));
    this.log.info(`[X20 ${this.ip}] Paused/stopped cleaning over LAN`);
  }

  async returnToDock(): Promise<void> {
    await this.queueCommand(() => this.action(3, 1));
    this.log.info(`[X20 ${this.ip}] Returning to dock over LAN`);
  }

  async setFanSpeed(speedPercent: number): Promise<void> {
    const mode = percentToX20FanMode(speedPercent);
    await this.queueCommand(async () => {
      const results = await this.call<MiotPropertyResult[]>('set_properties', [
        { did: REQUEST_DID, siid: 2, piid: 3, value: mode },
      ]);
      this.assertResults(results, 'set fan mode');
    });
    this.log.debug(`[X20 ${this.ip}] Fan mode set to ${mode} over LAN`);
  }

  async setCleanMode(mode: X20CleanMode): Promise<void> {
    const value = X20_CLEAN_SET[mode];
    await this.queueCommand(async () => {
      const results = await this.call<MiotPropertyResult[]>('set_properties', [
        { did: REQUEST_DID, siid: 4, piid: 23, value },
      ]);
      this.assertResults(results, `set clean mode (${mode})`);
    });
    this.log.info(`[X20 ${this.ip}] Clean mode set to ${mode} (${value}) over LAN`);
  }

  async setWaterLevel(level: 1 | 2 | 3): Promise<void> {
    await this.queueCommand(async () => {
      const results = await this.call<MiotPropertyResult[]>('set_properties', [
        { did: REQUEST_DID, siid: 4, piid: 5, value: level },
      ]);
      this.assertResults(results, `set water level (${level})`);
    });
    this.log.info(`[X20 ${this.ip}] Water level set to ${level} over LAN`);
  }

  async cleanSegments(segmentIds: number[]): Promise<void> {
    const ids = [...new Set(segmentIds)]
      .filter((id) => Number.isInteger(id) && id > 0)
      .sort((a, b) => a - b);
    if (!ids.length) throw new Error('No valid X20+ room IDs were selected');

    await this.queueCommand(async () => {
      const { cleaningMode, mopMode } = await this.getAreaCleaningSettings();
      await this.sendAction(
        buildX20AreaCleanPayload(ids, cleaningMode, mopMode),
        'start selected-room cleaning',
      );
    });
    this.log.info(`[X20 ${this.ip}] Started room cleaning for ${ids.join(', ')}`);
  }

  async getRoomMapping(): Promise<RoborockRoom[]> {
    try {
      const [schedule] = await this.getProperties([{ siid: 8, piid: 2 }]);
      if (!schedule || schedule.code !== 0) return [];
      const ids = roomIdsFromTimerClean(schedule.value);
      const rooms = ids.map((segmentId) => ({
        segmentId,
        name: `Room ${segmentId}`,
      }));
      this.log.info(
        rooms.length
          ? `[X20 ${this.ip}] Discovered ${rooms.length} room ID(s) from local schedules: ${ids.join(', ')}`
          : `[X20 ${this.ip}] No room IDs were present in local schedules`,
      );
      return rooms;
    } catch (error) {
      this.log.debug(`[X20 ${this.ip}] LAN room discovery unavailable: ${error}`);
      return [];
    }
  }

  async findRobot(): Promise<void> {
    await this.action(7, 1);
  }

  destroy(): void {
    this.connected = false;
    this.protocol.destroy();
  }

  private async getProperties(
    refs: ReadonlyArray<{ siid: number; piid: number }>,
  ): Promise<MiotPropertyResult[]> {
    const results: MiotPropertyResult[] = [];
    for (let offset = 0; offset < refs.length; offset += 10) {
      const params: MiotPropertyRequest[] = refs
        .slice(offset, offset + 10)
        .map(({ siid, piid }) => ({ did: REQUEST_DID, siid, piid }));
      const batch = await this.call<MiotPropertyResult[]>('get_properties', params);
      if (!Array.isArray(batch)) {
        throw new Error('X20+ returned an invalid get_properties response');
      }
      results.push(...batch);
    }
    return results;
  }

  private async action(
    siid: number,
    aiid: number,
    input: Array<{ piid: number; value: unknown }> = [],
  ): Promise<void> {
    await this.sendAction(
      buildX20ActionPayload(siid, aiid, input),
      `action ${siid}.${aiid}`,
    );
  }

  private async sendAction(
    payload: MiotActionPayload,
    operation: string,
  ): Promise<void> {
    const result = await this.call<MiotActionResult>(
      'action',
      payload,
    );
    this.assertResults(Array.isArray(result) ? result : [result], operation);
  }

  private async getAreaCleaningSettings(): Promise<{
    cleaningMode: number;
    mopMode: number;
  }> {
    const results = await this.getProperties([
      { siid: 4, piid: 4 },
      { siid: 4, piid: 5 },
    ]);
    const readMode = (
      piid: number,
      minimum: number,
      maximum: number,
      label: string,
    ): number => {
      const result = results.find((item) => item.siid === 4 && item.piid === piid);
      if (!result || result.code !== 0) {
        throw new Error(
          `X20+ could not read ${label} (code ${result?.code ?? 'missing'})`,
        );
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

  private assertResults(results: MiotActionResult[], operation: string): void {
    if (!Array.isArray(results) || !results.length) {
      throw new Error(`X20+ returned no result for ${operation}`);
    }
    const failed = results.find(
      (result) => typeof result.code !== 'number' || result.code !== 0,
    );
    if (failed) {
      throw new Error(
        `X20+ rejected ${operation} (code ${failed.code ?? 'missing'})`,
      );
    }
  }

  private queueCommand(operation: () => Promise<void>): Promise<void> {
    const queued = this.commandQueue.then(operation, operation);
    this.commandQueue = queued.then(
      () => undefined,
      () => undefined,
    );
    return queued;
  }

  private async call<T>(method: string, params: unknown): Promise<T> {
    const operation = this.operationQueue.then(
      () => this.protocol.call<T>(method, params),
      () => this.protocol.call<T>(method, params),
    );
    this.operationQueue = operation.then(
      () => undefined,
      () => undefined,
    );

    try {
      const result = await operation;
      this.connected = true;
      return result;
    } catch (error) {
      this.connected = false;
      throw error;
    }
  }
}
