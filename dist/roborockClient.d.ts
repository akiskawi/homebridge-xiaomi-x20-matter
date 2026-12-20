import type { Logger } from 'homebridge';
export declare const X20_CLEAN_SET: {
    readonly sweepAndMop: 198656;
    readonly mopOnly: 198657;
    readonly sweepOnly: 198658;
    readonly sweepThenMop: 198659;
};
export type X20CleanMode = keyof typeof X20_CLEAN_SET;
export type RoborockStatus = 'cleaning' | 'servicing' | 'returning' | 'docked' | 'paused' | 'idle' | 'error';
export type ChargingState = 'charging' | 'notCharging' | 'full' | 'unknown';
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
export interface MiotActionPayload {
    did: string;
    siid: number;
    aiid: number;
    in: Array<{
        piid: number;
        value: unknown;
    }>;
}
/** Map the official xiaomi.vacuum.c102gl status enum to Matter states. */
export declare function mapX20Status(status: number): RoborockStatus | undefined;
export declare function mapX20ChargingState(state: number): ChargingState;
export declare function buildX20ActionPayload(siid: number, aiid: number, input?: Array<{
    piid: number;
    value: unknown;
}>): MiotActionPayload;
/**
 * Build the X20+ room-cleaning action used by Xiaomi's own c102gl plugin.
 *
 * Although the public MIoT spec advertises vacuum action 2.3, current X20+
 * firmware acknowledges that action without starting. The official app uses
 * vacuum-extend action 4.1 with work mode 18 and a JSON selection instead.
 */
export declare function buildX20AreaCleanPayload(segmentIds: number[], cleaningMode: number, mopMode: number): MiotActionPayload;
export declare function x20FanModeToPercent(mode: number): number;
export declare function percentToX20FanMode(percent: number): 0 | 1 | 2 | 3;
/** Extract room IDs from the X20+ timer-clean property without cloud access. */
export declare function roomIdsFromTimerClean(value: unknown): number[];
/**
 * X20+-specific local MIoT client. The historic class name is kept to minimize
 * changes in the upstream Matter bridge, but no Roborock RPC is used.
 */
export declare class RoborockClient {
    private readonly ip;
    private readonly log;
    private readonly protocol;
    private model;
    private connected;
    private lastState;
    private lastUnknownStatus;
    private operationQueue;
    private commandQueue;
    constructor(ip: string, token: string, log: Logger);
    connect(): Promise<void>;
    isConnected(): boolean;
    getModel(): string;
    getStableId(): string;
    getState(): Promise<RoborockState>;
    startCleaning(): Promise<void>;
    pauseCleaning(): Promise<void>;
    returnToDock(): Promise<void>;
    setFanSpeed(speedPercent: number): Promise<void>;
    setCleanMode(mode: X20CleanMode): Promise<void>;
    setWaterLevel(level: 1 | 2 | 3): Promise<void>;
    cleanSegments(segmentIds: number[]): Promise<void>;
    getRoomMapping(): Promise<RoborockRoom[]>;
    findRobot(): Promise<void>;
    destroy(): void;
    private getProperties;
    private action;
    private sendAction;
    private getAreaCleaningSettings;
    private assertResults;
    private queueCommand;
    private call;
}
//# sourceMappingURL=roborockClient.d.ts.map