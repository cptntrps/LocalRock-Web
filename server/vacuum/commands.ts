import { NEW_RECT_CARPET_FLAGS, MAX_MAP_COORD_MM, MAX_RESTRICTION_VERTICES, restrictionVertexCount, type MapZone, type VirtualWall } from '../../shared/map.js';
import { FanPower, WaterBoxMode, isCustomizeModeSet, isSmartModeSet, mapNameBlocker, normalizeWaterMode, type RoomCleanMode } from '../../shared/codes.js';
import type { SmartWashSettings } from '../../shared/dock.js';
import { mapIndexBlocker } from '../../shared/mapEdit.js';
import { asInt, errorCode, isObject, type V1Response } from '../protocol/envelope.js';
import { JsonDouble, type JsonValue } from '../protocol/json.js';
import { MapEditError, RobotCommandError, RobotSilentError, RobotUnsupportedCommandError } from './errors.js';
import type { DataParamsFormat, VacuumSession } from './session.js';

/*
 * Robot commands, ported from LocalRock's Commands.kt, MapEditCommands.kt, CleanSequence.kt,
 * RoomCleanModes.kt and SmartPlan.kt. Map-edit payloads are copied from captures of the official
 * app on an S8 Pro Ultra (see test/commands.test.ts for the captured strings).
 */

export function requireOk(resp: V1Response, method: string): V1Response {
  if (resp.error) throw new RobotCommandError(method, resp.error);
  return resp;
}

// ---- Basic control --------------------------------------------------------------------------

export const appStart = (s: VacuumSession) => s.sendCommand('app_start');
export const appPause = (s: VacuumSession) => s.sendCommand('app_pause');
export const appStop = (s: VacuumSession) => s.sendCommand('app_stop');
export const appCharge = (s: VacuumSession) => s.sendCommand('app_charge');
/** What the official app sends for Skip during a room clean; without `source` a Saros 10R answers -10007 invalid params. */
export const skipCurrentCleaningAreaParams = (): JsonValue => ({ source: 2 });
/** Leave the room being cleaned and go on with the next room of the task. */
export const appSkipCurrentCleaningArea = (s: VacuumSession) => s.sendCommand('app_skip_current_cleaning_area', skipCurrentCleaningAreaParams());
export const getRoomMapping = (s: VacuumSession) => s.sendCommand('get_room_mapping');
export const getStatusRaw = (s: VacuumSession, timeoutMs?: number) =>
  s.sendCommand('get_status', [], timeoutMs ? { timeoutMs } : {});

export function appSegmentClean(s: VacuumSession, roomIds: number[], repeat = 1) {
  return s.sendCommand('app_segment_clean', [{ segments: roomIds, repeat }]);
}

export const setCustomMode = (s: VacuumSession, level: number) => s.sendCommand('set_custom_mode', [level]);
export const setWaterBoxCustomMode = (s: VacuumSession, level: number) => s.sendCommand('set_water_box_custom_mode', [level]);
export const getConsumable = (s: VacuumSession) => s.sendCommand('get_consumable');
export const appStartCollectDust = (s: VacuumSession) => s.sendCommand('app_start_collect_dust');
export const appStartWash = (s: VacuumSession) => s.sendCommand('app_start_wash');
export const appStopWash = (s: VacuumSession) => s.sendCommand('app_stop_wash');
export const getCleanRecord = (s: VacuumSession, recordId: number) => s.sendCommand('get_clean_record', [recordId]);
export const getCleanSummary = (s: VacuumSession) => s.sendCommand('get_clean_summary');
/** A run's timeline, a page at a time; the Curv 2 Flow answers it, the Qrevo Pro does not recognise the method. */
export const getCleanDetail = (s: VacuumSession, begin: number, from: number) => s.sendCommandRaw('get_clean_detail', { begin, type: 0, id: 0, from });
export const resetConsumable = (s: VacuumSession, field: string) => s.sendCommand('reset_consumable', [field]);
export const findMe = (s: VacuumSession) => s.sendCommand('find_me');
export const appRcStart = (s: VacuumSession) => s.sendCommand('app_rc_start');
export const appRcEnd = (s: VacuumSession) => s.sendCommand('app_rc_end');

export function appRcMove(s: VacuumSession, velocity: number, omega: number, durationMs: number) {
  return s.sendCommand('app_rc_move', [{
    velocity: new JsonDouble(velocity),
    omega: new JsonDouble(omega),
    duration: Math.round(durationMs),
  }]);
}

export const appGotoTarget = (s: VacuumSession, x: number, y: number) => s.sendCommand('app_goto_target', [x, y]);

export interface ZoneRect { x1: number; y1: number; x2: number; y2: number; times: number }

export function appZonedClean(s: VacuumSession, zones: ZoneRect[]) {
  return s.sendCommand('app_zoned_clean', zones.map((z) => [z.x1, z.y1, z.x2, z.y2, z.times]));
}

export const getTimer = (s: VacuumSession) => s.sendCommand('get_timer');

export function setTimer(s: VacuumSession, id: string, enabled: boolean, cron: string) {
  return s.sendCommand('set_timer', [[id, [enabled ? 'on' : 'off', [cron, ['start_clean', {}]]]]]);
}

export const delTimer = (s: VacuumSession, id: string) => s.sendCommand('del_timer', [id]);
export const updTimer = (s: VacuumSession, id: string, enabled: boolean) => s.sendCommand('upd_timer', [[id, enabled ? 'on' : 'off']]);

export const getSoundVolume = (s: VacuumSession) => s.sendCommand('get_sound_volume');
export const setSoundVolume = (s: VacuumSession, volume: number) => s.sendCommand('change_sound_volume', [volume]);
export const getChildLock = (s: VacuumSession) => s.sendCommand('get_child_lock_status');
export const setChildLock = (s: VacuumSession, locked: boolean) => s.sendCommandRaw('set_child_lock_status', { lock_status: locked ? 1 : 0 });
export const getLedStatus = (s: VacuumSession) => s.sendCommand('get_led_status');
/**
 * The LED is the bare value [1], the shape get_led_status answers: an S8 Pro Ultra (a70) and a Qrevo
 * Curv 2 Flow (a245) answer [{"led_status": 1}] with -10005 "Invalid type".
 */
export const ledStatusParams = (on: boolean): JsonValue => [on ? 1 : 0];
export const setLedStatus = (s: VacuumSession, on: boolean) => s.sendCommand('set_led_status', ledStatusParams(on));
export const getMopMode = (s: VacuumSession) => s.sendCommand('get_mop_mode');
export const setMopMode = (s: VacuumSession, mode: number) => s.sendCommand('set_mop_mode', [mode]);

/** The suction, water and route codes one set_clean_motor_mode call carries. */
export interface MotorModes { fan: number; water: number; mop: number }

/**
 * The robot's current three codes to resend with a single change, when a refusal of set_custom_mode,
 * set_water_box_custom_mode or set_mop_mode is worth retrying as one set_clean_motor_mode call; null
 * when it is not. A Saros 20 Neo (a296, 02.29.56) answers -10005 to set_custom_mode 102-105 and to
 * some set_mop_mode values that the combined call accepts. Only -10005 is retried, and only with all
 * three known. The codes stay raw, as the robot reported them. SmartPlan and per-room settings own
 * all three, so they are left alone.
 */
export function motorModesForFallback(code: number | null, fan: number | undefined, water: number | undefined, mop: number | null | undefined): MotorModes | null {
  if (code !== PARAM_FORMAT_REFUSED_CODE) return null;
  if (fan === undefined || water === undefined || mop === null || mop === undefined) return null;
  if (isSmartModeSet(fan, water, mop) || isCustomizeModeSet(fan, water, mop)) return null;
  return { fan, water, mop };
}

/** {"type", "fan_power", "water_box_mode", "mop_mode"} and "repeat" for type 1 when given. */
export function cleanSequenceTypeParams(type: number, fan: number, water: number, mop: number, repeat: number | null = null): JsonValue {
  const out: Record<string, JsonValue> = { type, fan_power: fan, water_box_mode: water, mop_mode: mop };
  if (type === 1 && repeat !== null) out['repeat'] = repeat;
  return out;
}

/** Turns vacuum-then-mop on (type 1) or off (type 0), with the three codes to clean with. */
export const setCleanSequenceType = (s: VacuumSession, type: number, fan: number, water: number, mop: number, repeat: number | null = null) =>
  s.sendCommandRaw('app_set_clean_sequence_type', cleanSequenceTypeParams(type, fan, water, mop, repeat));

/** Sets suction, water and route at once; the only way in or out of SmartPlan. */
export function encodeCleanMotorModeParams(fanPower: number, waterBoxMode: number, mopMode: number): JsonValue {
  return [{ fan_power: fanPower, water_box_mode: waterBoxMode, mop_mode: mopMode }];
}

export const setCleanMotorMode = (s: VacuumSession, fan: number, water: number, mop: number) =>
  s.sendCommandRaw('set_clean_motor_mode', encodeCleanMotorModeParams(fan, water, mop));

export const appSetDryerStatus = (s: VacuumSession, on: boolean) => s.sendCommandRaw('app_set_dryer_status', { status: on ? 1 : 0 });
export const getCarpetCleanMode = (s: VacuumSession) => s.sendCommand('get_carpet_clean_mode');
/** A bare object like the official app; a Curv 2 Flow refuses the list form ("param is not an object"). */
export const setCarpetCleanMode = (s: VacuumSession, mode: number) => s.sendCommandRaw('set_carpet_clean_mode', { carpet_clean_mode: mode });
export const getWashTowelMode = (s: VacuumSession) => s.sendCommand('get_wash_towel_mode');
export const setWashTowelMode = (s: VacuumSession, mode: number) => s.sendCommandRaw('set_wash_towel_mode', { wash_mode: mode });
export const getSmartWashParams = (s: VacuumSession) => s.sendCommand('get_smart_wash_params');
export const setSmartWashParams = (s: VacuumSession, settings: SmartWashSettings) =>
  s.sendCommandRaw('set_smart_wash_params', { smart_wash: settings.mode, wash_interval: settings.intervalSeconds });

/** {"smart_wash": mode, "wash_interval": seconds}; null without a positive interval. */
export function parseSmartWashSettings(result: unknown): SmartWashSettings | null {
  const o = Array.isArray(result) ? result[0] : result;
  if (!isObject(o)) return null;
  const mode = asInt(o['smart_wash']);
  const interval = asInt(o['wash_interval']);
  return mode !== null && interval !== null && interval > 0 ? { mode, intervalSeconds: interval } : null;
}

export const getInitStatus = (s: VacuumSession) => s.sendCommand('app_get_init_status');
export const robotSettingReadParams = (name: string): JsonValue => ({ name });
export const robotSettingWriteParams = (name: string, status: number): JsonValue => ({ name, status });
export const getRobotSetting = (s: VacuumSession, name: string) => s.sendCommandRaw('app_get_robot_setting', robotSettingReadParams(name));
export const setRobotSetting = (s: VacuumSession, name: string, status: number) => s.sendCommandRaw('app_set_robot_setting', robotSettingWriteParams(name, status));

/** The Matter commands and the pet search take an empty object, not an empty list. */
export const getMatterStatus = (s: VacuumSession) => s.sendCommandRaw('matter.get_status', {});
export const downloadMatterKey = (s: VacuumSession) => s.sendCommandRaw('matter.dnld_key', {});
export const resetMatter = (s: VacuumSession) => s.sendCommandRaw('matter.reset', {});
/** Find my pet: the robot goes looking and reports found or not found as an event. */
export const startPetSearch = (s: VacuumSession) => s.sendCommandRaw('app_start_pet_patrol', {});

/** The robot's own OTA commands; both take an empty list. */
export const getOtaState = (s: VacuumSession, timeoutMs?: number) => s.sendCommandRaw('get_ota_state', [], timeoutMs ? { timeoutMs } : {});
export const getOtaProgress = (s: VacuumSession) => s.sendCommandRaw('get_ota_progress', []);

/** {"ota_state": "idle|downloading|installing|wait_install|failed"}. */
export function parseOtaState(result: unknown): string | null {
  const o = Array.isArray(result) ? result[0] : result;
  return isObject(o) && typeof o['ota_state'] === 'string' ? o['ota_state'] : null;
}

/** {"ota_progress": 0..100}; the robot answers 0 while it installs. */
export function parseOtaProgress(result: unknown): number | null {
  const o = Array.isArray(result) ? result[0] : result;
  return isObject(o) ? asInt(o['ota_progress']) : null;
}

export const getVoiceServiceSwitch = (s: VacuumSession) => s.sendCommand('get_voice_service_switch');
export const setVoiceServiceSwitch = (s: VacuumSession, params: JsonValue) => s.sendCommandRaw('set_voice_service_switch', params);
export const getCurrentSound = (s: VacuumSession) => s.sendCommand('get_current_sound');
export const getVoiceHistorySummary = (s: VacuumSession) => s.sendCommand('get_voice_history_summary');
export const getVoiceHistory = (s: VacuumSession, minId: number, maxId: number) => s.sendCommandRaw('get_voice_history', { min_id: minId, max_id: maxId });
export const getSoundProgress = (s: VacuumSession) => s.sendCommand('get_sound_progress');
/** The robot downloads the pack from params.url itself, so the URL must be reachable from the robot. */
export const installSound = (s: VacuumSession, params: JsonValue) => s.sendCommandRaw('dnld_install_sound', params);

export const getDryerSetting = (s: VacuumSession) => s.sendCommand('app_get_dryer_setting');
export const setDryerSetting = (s: VacuumSession, body: Record<string, JsonValue>) => s.sendCommandRaw('app_set_dryer_setting', body);

/**
 * The body for app_set_dryer_setting: the answer the robot gave with only `status`, and `on.dry_time`
 * when given, changed. The answer carries more than those two, and it is not known whether the robot
 * merges a shorter body or replaces what it holds, so everything it reported is sent back.
 */
export function dryerSettingBody(reported: Record<string, JsonValue> | null, enabled: boolean, dryTimeSeconds: number | null): Record<string, JsonValue> {
  const body: Record<string, JsonValue> = { ...(reported ?? {}) };
  body['status'] = enabled ? 1 : 0;
  if (dryTimeSeconds !== null) {
    const prevOn = reported?.['on'];
    const on: Record<string, JsonValue> = isObject(prevOn) ? { ...(prevOn as Record<string, JsonValue>) } : {};
    on['dry_time'] = dryTimeSeconds;
    body['on'] = on;
  }
  return body;
}

/** The read answers {"wash_water_temperature": n}, where the setter takes {"values": n}. */
export const getWashWaterTemperature = (s: VacuumSession) => s.sendCommand('get_wash_water_temperature');
export const setWashWaterTemperature = (s: VacuumSession, value: number) => s.sendCommandRaw('set_wash_water_temperature', { values: value });

export const getValleyElectricityTimer = (s: VacuumSession) => s.sendCommand('get_valley_electricity_timer');
export const setValleyElectricityTimer = (s: VacuumSession, sh: number, sm: number, eh: number, em: number) =>
  s.sendCommand('set_valley_electricity_timer', [sh, sm, eh, em]);
export const closeValleyElectricityTimer = (s: VacuumSession) => s.sendCommand('close_valley_electricity_timer');

/**
 * Drains the robot's built-in water tank through the dock (captured on a Qrevo Pro, fw 02.15.26:
 * the robot answers ["ok"] and goes from state 8 to 23). The parameter is an empty object.
 */
export const APP_EMPTY_INBUILT_WATER_TANK = 'app_empty_inbuilt_water_tank';
export const emptyInbuiltWaterTank = (s: VacuumSession) => s.sendCommandRaw(APP_EMPTY_INBUILT_WATER_TANK, {});
export const getDustCollectionMode = (s: VacuumSession) => s.sendCommand('get_dust_collection_mode');
export const setDustCollectionMode = (s: VacuumSession, mode: number) => s.sendCommandRaw('set_dust_collection_mode', { mode });
export const getDndTimer = (s: VacuumSession) => s.sendCommand('get_dnd_timer');
export const setDndTimer = (s: VacuumSession, sh: number, sm: number, eh: number, em: number) =>
  s.sendCommand('set_dnd_timer', [{ start_hour: sh, start_minute: sm, end_hour: eh, end_minute: em }]);
export const closeDndTimer = (s: VacuumSession) => s.sendCommand('close_dnd_timer');
export const getMultiMapsList = (s: VacuumSession) => s.sendCommand('get_multi_maps_list');

// ---- The {"data": ..., "need_retry": 1} form and its plain fallback ------------------------

/** The robot's answer to params in a shape it does not take (S7: "Param is not an array"). */
export const PARAM_FORMAT_REFUSED_CODE = -10005;
/** The robot's answer when it can't divide a room along the given line. */
export const SPLIT_FAILED_CODE = -10006;
/** Firmware that knows the wrapped form acknowledged it with ["retry"] within a second. */
const RETRY_ACK_TIMEOUT_MS = 6_000;
/** Map edits make the robot rewrite its map; the captured final answers took 2-4 s. */
export const MAP_EDIT_TIMEOUT_MS = 20_000;

export function withRetry(data: JsonValue): JsonValue {
  return { data, need_retry: 1 };
}

/**
 * Send a command whose captured params are {"data": data, "need_retry": 1}. Older firmware takes
 * `data` alone, so the plain form follows when the robot refuses the shape (-10005) or stays
 * silent. Once the plain form has been taken, `format` keeps the robot on it.
 */
export async function sendDataCommand(
  format: DataParamsFormat,
  data: JsonValue,
  send: (params: JsonValue, wrapped: boolean) => Promise<V1Response>,
): Promise<V1Response> {
  if (!format.plain) {
    let answer: V1Response | null = null;
    try {
      answer = await send(withRetry(data), true);
    } catch (e) {
      if (!(e instanceof RobotSilentError)) throw e;
    }
    if (answer && errorCode(answer.error) !== PARAM_FORMAT_REFUSED_CODE) return answer;
  }
  const answer = await send(data, false);
  if (errorCode(answer.error) !== PARAM_FORMAT_REFUSED_CODE) format.plain = true;
  return answer;
}

export async function sendData(s: VacuumSession, method: string, data: JsonValue): Promise<V1Response> {
  const answer = await sendDataCommand(s.dataParamsFormat, data, (params, wrapped) =>
    s.sendCommandRaw(method, params, {
      timeoutMs: MAP_EDIT_TIMEOUT_MS,
      ...(wrapped ? { firstReplyTimeoutMs: RETRY_ACK_TIMEOUT_MS } : {}),
    }));
  return requireOk(answer, method);
}

// ---- Map editing ----------------------------------------------------------------------------

const SAVE_MAP_TYPE_NO_GO = 0;
const SAVE_MAP_TYPE_WALL = 1;
/** Trailing entry the official app always appends to save_map: [100, mapIndex]. */
const SAVE_MAP_TYPE_MAP_INDEX = 100;
const NO_DIRECTION = -1;
export const CARPET_AREA_TYPE = 1;
export const THRESHOLD_TYPE = 2;

function coord(v: number): number {
  if (!Number.isInteger(v) || v < 0 || v > MAX_MAP_COORD_MM) throw new MapEditError(`Coordinate ${v} mm is outside the map`);
  return v;
}

function quad(z: MapZone): number[] {
  return [coord(z.x0), coord(z.y0), coord(z.x1), coord(z.y1), coord(z.x2), coord(z.y2), coord(z.x3), coord(z.y3)];
}

/** [walls..., no-go zones..., [100, mapIndex]], the order the official app used. */
export function saveMapData(noGoZones: MapZone[], walls: VirtualWall[], mapIndex: number): JsonValue {
  const vertices = restrictionVertexCount(walls.length, noGoZones.length);
  if (vertices > MAX_RESTRICTION_VERTICES) {
    throw new MapEditError(`Too many restrictions: ${vertices} of ${MAX_RESTRICTION_VERTICES} points used`);
  }
  const entries: JsonValue[] = [];
  for (const w of walls) entries.push([SAVE_MAP_TYPE_WALL, coord(w.x0), coord(w.y0), coord(w.x1), coord(w.y1)]);
  for (const z of noGoZones) entries.push([SAVE_MAP_TYPE_NO_GO, ...quad(z)]);
  entries.push([SAVE_MAP_TYPE_MAP_INDEX, mapIndex]);
  return entries;
}

export function splitSegmentData(segment: number, xA: number, yA: number, xB: number, yB: number): JsonValue {
  return [segment, coord(xA), coord(yA), coord(xB), coord(yB)];
}

export function mergeSegmentData(a: number, b: number): JsonValue {
  return [a, b];
}

/** {"data": [[segment, material, direction]]}; direction is -1 unless the floor is wood. */
export function encodeGroundMaterialParams(segment: number, materialId: number, direction: number | null): JsonValue {
  return { data: [[segment, materialId, direction ?? NO_DIRECTION]] };
}

/** One row of the robot's segment table, as get_room_mapping returns it; tagId is null on firmware without a tag column. */
export interface SegmentEntry {
  segment: number;
  roomId: string;
  tagId: number | null;
}

/**
 * Tag for a segment the robot lists without one: a segment that gets its first table entry, or any
 * row on firmware without a tag column. In the capture the official app gave the previously unlisted
 * segment 24 tag 12 when the user named it.
 */
export const NEW_SEGMENT_TAG = 12;

/**
 * The robot's get_room_mapping answer as [segment, roomId, tag] rows, or [segment, roomId] rows on
 * firmware without tags (S7 on 02.16.12, S4 on 02.06.26). An empty list means no room has been
 * assigned yet (S7 Max Ultra, Qrevo Edge). Null means the answer is not a table this app can write
 * back whole, so name_segment must not be sent; a table that mixes the two row shapes is one of those.
 */
export function parseSegmentTable(result: unknown): SegmentEntry[] | null {
  if (!Array.isArray(result)) return null;
  const first = result[0];
  const tagged = Array.isArray(first) ? first.length >= 3 : undefined;
  const out: SegmentEntry[] = [];
  for (const row of result) {
    if (!Array.isArray(row) || row.length < 2 || (row.length >= 3) !== tagged) return null;
    const segment = asInt(row[0]);
    const rawId = row[1];
    if (segment === null || (typeof rawId !== 'string' && typeof rawId !== 'number')) return null;
    let tagId: number | null = null;
    if (row.length >= 3) {
      tagId = asInt(row[2]);
      if (tagId === null) return null;
    }
    out.push({ segment, roomId: String(rawId), tagId });
  }
  return out;
}

/**
 * The whole table sorted by segment, like the official app sent it. Firmware without a tag column
 * took 12 on a named segment (S7, 2026-11-15) and still lists no tag afterwards, so an untagged row
 * is written back with it.
 */
export function nameSegmentData(table: SegmentEntry[]): JsonValue {
  return [...table]
    .sort((a, b) => a.segment - b.segment)
    .map((e) => ({ iotRoomId: e.roomId, robotRoomId: e.segment, robotTagId: e.tagId ?? NEW_SEGMENT_TAG }));
}

/** The final name_segment answer: [{"oldId": 16, "newId": 16}, ...] as old -> new. */
export function parseSegmentRenumbering(result: unknown): Map<number, number> {
  const out = new Map<number, number>();
  if (!Array.isArray(result)) return out;
  for (const e of result) {
    if (!isObject(e)) continue;
    const oldId = asInt(e['oldId']);
    const newId = asInt(e['newId']);
    if (oldId !== null && newId !== null) out.set(oldId, newId);
  }
  return out;
}

/**
 * {"map_index": 0, "type": 1, "zone_data": [[8 coords], ...]}, the complete set of carpets. A map
 * that stores carpet flags gets "flags" first, one per carpet; new carpets get the rectangle value.
 */
export function encodeCarpetAreaParams(carpets: MapZone[], mapIndex: number, withFlags: boolean): JsonValue {
  const problem = mapIndexBlocker(mapIndex);
  if (problem) throw new MapEditError(problem);
  const out: Record<string, JsonValue> = {};
  if (withFlags) out['flags'] = carpets.map((c) => c.flags ?? NEW_RECT_CARPET_FLAGS);
  out['map_index'] = mapIndex;
  out['type'] = CARPET_AREA_TYPE;
  out['zone_data'] = carpets.map(quad);
  return out;
}

/** {"map_index": 0, "sides_infos": [[0,0,0,0], ...], "zones": [[2, 8 coords], ...]}, the complete set. */
export function encodeThresholdParams(thresholds: MapZone[], mapIndex: number): JsonValue {
  const problem = mapIndexBlocker(mapIndex);
  if (problem) throw new MapEditError(problem);
  return {
    map_index: mapIndex,
    sides_infos: thresholds.map(() => [0, 0, 0, 0]),
    zones: thresholds.map((t) => [THRESHOLD_TYPE, ...quad(t)]),
  };
}

/**
 * The two ways to send a split line, in the order to try them: the robot refused a line and
 * accepted it with its ends swapped; the accepted one started at the lower Y.
 */
export function splitLineAttempts(a: [number, number], b: [number, number]): Array<[[number, number], [number, number]]> {
  const aFirst = a[1] < b[1] || (a[1] === b[1] && a[0] <= b[0]);
  const first: [[number, number], [number, number]] = aFirst ? [a, b] : [b, a];
  return [first, [first[1], first[0]]];
}

export const startEditMap = async (s: VacuumSession) => requireOk(await s.sendCommand('start_edit_map'), 'start_edit_map');
export const endEditMap = async (s: VacuumSession) => requireOk(await s.sendCommand('end_edit_map'), 'end_edit_map');

/** Run `block` between start_edit_map and end_edit_map; end_edit_map is sent even when it fails. */
export async function inEditSession<T>(s: VacuumSession, block: () => Promise<T>): Promise<T> {
  await startEditMap(s);
  try {
    return await block();
  } finally {
    try { await endEditMap(s); } catch { /* best effort */ }
  }
}

export const saveMap = (s: VacuumSession, noGo: MapZone[], walls: VirtualWall[], mapIndex: number) =>
  sendData(s, 'save_map', saveMapData(noGo, walls, mapIndex));

/** True when the answer is "unknown_method", bare or as the only item of a list. */
export function isUnknownMethod(resp: V1Response): boolean {
  const r = resp.result;
  const v = Array.isArray(r) && r.length === 1 ? r[0] : r;
  return v === 'unknown_method';
}

/** requireOk, and also fails when the robot doesn't know the command; that answer carries no error object. */
export function requireApplied(resp: V1Response, method: string): V1Response {
  requireOk(resp, method);
  if (isUnknownMethod(resp)) throw new RobotUnsupportedCommandError(method);
  return resp;
}

export const setCarpetAreas = async (s: VacuumSession, carpets: MapZone[], mapIndex: number, withFlags: boolean) =>
  requireApplied(await s.sendCommandRaw('set_carpet_area', encodeCarpetAreaParams(carpets, mapIndex, withFlags), { timeoutMs: MAP_EDIT_TIMEOUT_MS }), 'set_carpet_area');

export const setThresholds = async (s: VacuumSession, thresholds: MapZone[], mapIndex: number) =>
  requireApplied(await s.sendCommandRaw('app_set_smart_door_sill', encodeThresholdParams(thresholds, mapIndex), { timeoutMs: MAP_EDIT_TIMEOUT_MS }), 'app_set_smart_door_sill');

export const mergeSegment = (s: VacuumSession, a: number, b: number) => sendData(s, 'merge_segment', mergeSegmentData(a, b));

export const splitSegment = (s: VacuumSession, segment: number, xA: number, yA: number, xB: number, yB: number) =>
  sendData(s, 'split_segment', splitSegmentData(segment, xA, yA, xB, yB));

export const setSegmentGroundMaterial = async (s: VacuumSession, segment: number, materialId: number, direction: number | null) =>
  requireOk(await s.sendCommandRaw('set_segment_ground_material', encodeGroundMaterialParams(segment, materialId, direction), { timeoutMs: MAP_EDIT_TIMEOUT_MS }), 'set_segment_ground_material');

export const nameSegment = (s: VacuumSession, table: SegmentEntry[]) => sendData(s, 'name_segment', nameSegmentData(table));

// ---- Map management -------------------------------------------------------------------------

/** [{"length": 4, "multi_map": 0, "name": "Test"}] */
export function encodeNameMultiMapParams(mapFlag: number, name: string): JsonValue {
  const problem = mapNameBlocker(name);
  if (problem) throw new MapEditError(problem);
  return [{ length: name.length, multi_map: mapFlag, name }];
}

export const nameMultiMap = async (s: VacuumSession, mapFlag: number, name: string) =>
  requireOk(await s.sendCommand('name_multi_map', encodeNameMultiMapParams(mapFlag, name)), 'name_multi_map');

/** Deletes the map with its rooms, names, zones, walls, carpets and thresholds. */
export const deleteMap = async (s: VacuumSession, mapFlag: number) => requireOk(await s.sendCommand('del_map', [mapFlag]), 'del_map');

/*
 * On-robot map backups, from captures of the official app on the S8 Pro Ultra (with multi-level maps on
 * and off). The robot keeps one backup per saved map (max_bak_map 1), listed under the map as bak_maps.
 * Backing up replaces it. Neither command used need_retry or start/end_edit_map.
 */

/** {"map_flag": 0}, the form manual_bak_map and recover_multi_map were captured with. */
export const encodeMapFlagParams = (mapFlag: number): JsonValue => ({ map_flag: mapFlag });

/** Replaces mapFlag's backup with the map as it is now. Answered ["ok"] within 2 s. */
export const backupMap = (s: VacuumSession, mapFlag: number) =>
  s.sendCommandRaw('manual_bak_map', encodeMapFlagParams(mapFlag), { timeoutMs: MAP_EDIT_TIMEOUT_MS });

/** Puts mapFlag back to its backup. Answered ["ok"] after about 2.5 s. */
export const restoreMapBackup = (s: VacuumSession, mapFlag: number) =>
  s.sendCommandRaw('recover_multi_map', encodeMapFlagParams(mapFlag), { timeoutMs: MAP_EDIT_TIMEOUT_MS });

export const startBuildMap = async (s: VacuumSession) => requireOk(await s.sendCommand('app_start_build_map'), 'app_start_build_map');

export const loadMultiMap = (s: VacuumSession, mapFlag: number) => sendData(s, 'load_multi_map', [mapFlag]);

/** manual_segment_map [{"map_flag": -1}]: store the map just built as a new map (answer took ~7 s). */
export const saveNewMap = async (s: VacuumSession) =>
  requireOk(await s.sendCommand('manual_segment_map', [{ map_flag: -1 }], { timeoutMs: 60_000 }), 'manual_segment_map');

export function labStatusData(labStatus: number, reserveMap: number | null): JsonValue {
  const entry: Record<string, JsonValue> = { lab_status: labStatus };
  if (reserveMap !== null) entry['reserve_map'] = reserveMap;
  return [entry];
}

export const setLabStatus = (s: VacuumSession, labStatus: number, reserveMap: number | null) =>
  sendData(s, 'set_lab_status', labStatusData(labStatus, reserveMap));

export const setSwitchMapMode = async (s: VacuumSession, mode: number) =>
  requireOk(await s.sendCommandRaw('set_switch_map_mode', { mode }), 'set_switch_map_mode');

// ---- Cleaning order -------------------------------------------------------------------------

export function parseCleanSequence(result: unknown): number[] {
  if (!Array.isArray(result)) return [];
  return result.map(asInt).filter((v): v is number => v !== null);
}

/**
 * The sequence to store so the robot cleans `picked` in that order: picked rooms first, then the
 * rest of `stored`. Null when nothing has to change.
 */
export function cleanSequenceFor(picked: number[], stored: number[]): number[] | null {
  const order = [...new Set(picked)];
  if (order.length < 2) return null;
  const storedPicked = stored.filter((s) => order.includes(s));
  if (storedPicked.length === order.length && storedPicked.every((v, i) => v === order[i])) return null;
  return [...new Set([...order, ...stored])];
}

export const getCleanSequence = async (s: VacuumSession) => requireOk(await s.sendCommand('get_clean_sequence'), 'get_clean_sequence');
export const setCleanSequence = (s: VacuumSession, order: number[]) => sendData(s, 'set_clean_sequence', order);

// ---- Per-room settings ----------------------------------------------------------------------

/** [{"fan_power", "mop_mode", "segment", "water_box_mode"}, ...], keys in the captured order. */
export function customizeCleanModeData(modes: RoomCleanMode[]): JsonValue {
  if (modes.length === 0) throw new MapEditError('There are no rooms to save settings for');
  if (modes.some((m) => m.fanPower === FanPower.OFF && m.waterBoxMode === WaterBoxMode.OFF)) {
    throw new MapEditError('Every room needs suction or water');
  }
  return modes.map((m) => ({ fan_power: m.fanPower, mop_mode: m.mopMode, segment: m.segment, water_box_mode: m.waterBoxMode }));
}

export function parseCustomizeCleanMode(result: unknown): RoomCleanMode[] {
  if (!Array.isArray(result)) return [];
  const out: RoomCleanMode[] = [];
  for (const e of result) {
    if (!isObject(e)) continue;
    const segment = asInt(e['segment']);
    const fanPower = asInt(e['fan_power']);
    const waterBoxMode = asInt(e['water_box_mode']);
    const mopMode = asInt(e['mop_mode']);
    if (segment === null || fanPower === null || waterBoxMode === null || mopMode === null) continue;
    out.push({ segment, fanPower, waterBoxMode, mopMode });
  }
  return out;
}

/** True when the robot holds `sent`, whatever else it holds and in whatever order. */
export function roomCleanModesStored(sent: RoomCleanMode[], stored: RoomCleanMode[]): boolean {
  const key = (m: RoomCleanMode) => `${m.segment}:${m.fanPower}:${normalizeWaterMode(m.waterBoxMode) ?? m.waterBoxMode}:${m.mopMode}`;
  const held = new Set(stored.map(key));
  return sent.every((m) => held.has(key(m)));
}

export const getCustomizeCleanMode = async (s: VacuumSession) =>
  requireOk(await s.sendCommand('get_customize_clean_mode'), 'get_customize_clean_mode');
export const setCustomizeCleanMode = (s: VacuumSession, modes: RoomCleanMode[]) =>
  sendData(s, 'set_customize_clean_mode', customizeCleanModeData(modes));

// ---- Camera ---------------------------------------------------------------------------------

/** The camera RPCs the browser may send; each takes a bare object or no params, as captured. */
export const CAMERA_METHODS: ReadonlySet<string> = new Set([
  'check_homesec_password',
  'get_homesec_connect_status',
  'start_camera_preview',
  'stop_camera_preview',
  'get_camera_status',
  'get_turn_server',
  'send_sdp_to_robot',
  'get_device_sdp',
  'send_ice_to_robot',
  'get_device_ice',
  // Two-way audio and the stream quality, as the app sends them.
  'start_voice_chat',
  'stop_voice_chat',
  'set_voice_chat_volume',
  'switch_video_quality',
]);
