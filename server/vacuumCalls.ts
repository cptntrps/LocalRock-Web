import { FanPower, MopRoute, WaterBoxMode } from '../shared/codes.js';
import { FloorMaterial, MAX_MAP_COORD_MM } from '../shared/map.js';
import { toMapDto, type App } from './app.js';
import { CAMERA_CONTROL_METHODS, cameraAllowsRobotControls, cameraControlTimeoutMs, cameraModelSupport, cameraShowsEntry } from '../shared/camera.js';
import { CAMERA_METHODS } from './vacuum/commands.js';
import type { JsonValue } from './protocol/json.js';
import { UserError } from './vacuum/errors.js';
import type { VacuumRepository } from './vacuum/repository.js';
import {
  bool, furnitureList, int, intList, num, obj, oneOf, point, roomModes, str, wallList, zoneList, type Args,
} from './validate.js';

/*
 * Every robot action the browser can ask for, by name, with its arguments checked. Mirrors what
 * LocalRock's screens call on VacuumViewModel / VacuumRepository.
 */

interface Call {
  run: (repo: VacuumRepository, args: Args, app: App, duid: string) => Promise<unknown>;
  /** Read the status again afterwards, as the app's VacuumViewModel.run does after an action. */
  refreshAfter?: boolean;
}

const FAN_LEVELS = [FanPower.QUIET, FanPower.BALANCED, FanPower.TURBO, FanPower.MAX, FanPower.OFF, FanPower.CUSTOM, FanPower.SMART] as const;
const WATER_LEVELS = [WaterBoxMode.OFF, WaterBoxMode.LOW, WaterBoxMode.MEDIUM, WaterBoxMode.HIGH, WaterBoxMode.CUSTOM, WaterBoxMode.SMART, WaterBoxMode.SLIDE_MEDIUM] as const;
const ROUTES = [MopRoute.STANDARD, MopRoute.DEEP, MopRoute.CUSTOM, MopRoute.DEEP_PLUS, MopRoute.FAST, MopRoute.SMART] as const;
const CONSUMABLE_FIELDS = new Set([
  'main_brush_work_time', 'side_brush_work_time', 'filter_work_time', 'sensor_dirty_time',
  'cleaning_brush_work_times', 'strainer_work_times',
]);

const action = (run: Call['run']): Call => ({ run, refreshAfter: true });
const read = (run: Call['run']): Call => ({ run });

export const CALLS: Record<string, Call> = {
  refreshMap: read(async (repo) => {
    await repo.fetchMap();
    await repo.rooms().catch(() => undefined);
  }),
  refreshStatus: read((repo) => repo.refreshStatus()),

  clean: action((repo) => repo.clean()),
  cleanRooms: action((repo, a) => repo.cleanRooms(intList(a['rooms'], 'rooms', 0, 255, 64, 1), oneOf(a['repeat'], 'cleaning count', [1, 2, 3] as const))),
  pause: action((repo) => repo.pause()),
  resume: action((repo) => repo.resume()),
  stop: action((repo) => repo.stop()),
  skipRoom: action((repo) => repo.skipRoom()),
  dock: action((repo) => repo.dock()),

  setFanPower: action((repo, a) => repo.setFanPower(oneOf(a['level'], 'suction', FAN_LEVELS))),
  setWaterBoxMode: action((repo, a) => repo.setWaterBoxMode(oneOf(a['level'], 'water flow', WATER_LEVELS))),
  setMopMode: action((repo, a) => repo.setMopMode(oneOf(a['mode'], 'route', ROUTES))),
  setCleanMotorMode: action((repo, a) => repo.setCleanMotorMode(
    oneOf(a['fan'], 'suction', FAN_LEVELS), oneOf(a['water'], 'water flow', WATER_LEVELS), oneOf(a['mop'], 'route', ROUTES),
  )),
  setCleanSequenceType: action((repo, a) => repo.setCleanSequenceType(
    int(a['type'], 'cleaning sequence', 0, 1),
    oneOf(a['fan'], 'suction', FAN_LEVELS), oneOf(a['water'], 'water flow', WATER_LEVELS), oneOf(a['mop'], 'route', ROUTES),
    a['repeat'] === null || a['repeat'] === undefined ? null : int(a['repeat'], 'repeat', 1, 3),
  )),
  fetchMopMode: read((repo) => repo.fetchMopMode()),
  fetchRoomCleanModes: read((repo) => repo.fetchRoomCleanModes()),
  saveRoomCleanModes: action((repo, a) => repo.saveRoomCleanModes(roomModes(a['modes']))),

  collectDust: action((repo) => repo.collectDust()),
  washMop: action((repo) => repo.washMop()),
  stopWash: action((repo) => repo.stopWash()),
  startDryer: action((repo) => repo.startDryer()),
  stopDryer: action((repo) => repo.stopDryer()),
  fetchDockSettings: read((repo) => repo.fetchDockSettings()),
  setWashMode: action((repo, a) => repo.setWashMode(oneOf(a['mode'], 'washing mode', [0, 1, 2, 8, 10] as const))),
  setWashFrequency: action((repo, a) => repo.setWashFrequency(
    int(a['mode'], 'wash frequency', 0, 2),
    a['intervalMinutes'] === null || a['intervalMinutes'] === undefined ? null : int(a['intervalMinutes'], 'wash interval', 10, 50),
  )),
  setAutoEmptyMode: action((repo, a) => repo.setAutoEmptyMode(oneOf(a['mode'], 'auto-empty mode', [0, 1, 2, 3, 4] as const))),
  setMopDrying: action((repo, a) => repo.setMopDrying(bool(a['enabled'], 'mop drying'))),
  setDryTime: action((repo, a) => repo.setDryTime(int(a['seconds'], 'drying time', 1800, 6 * 3600))),
  setWashWaterTemperature: action((repo, a) => repo.setWashWaterTemperature(int(a['value'], 'water temperature', 0, 2))),
  emptyInbuiltWaterTank: action((repo) => repo.emptyInbuiltWaterTank()),
  fetchValley: read((repo) => repo.fetchValley()),
  findPet: action((repo) => repo.startPetSearch()),
  fetchVoice: read((repo) => repo.fetchVoice()),
  setVoiceSwitch: action((repo, a) => repo.setVoiceSwitch(bool(a['on'], 'voice assistant'))),
  voiceHistory: read((repo) => repo.voiceHistory()),
  voicePacks: read((repo) => repo.voicePacks()),
  installVoicePack: read((repo, a) => repo.installVoicePack(int(a['sid'], 'voice pack', 0, 1_000_000))),
  checkFirmware: read(async (repo) => { await repo.checkFirmware(); await repo.resumeFirmwareWatch(); }),
  startFirmwareUpdate: read((repo) => repo.startFirmwareUpdate()),
  matterStatus: read((repo) => repo.matterStatus()),
  matterRequestKey: read((repo) => repo.requestMatterKey()),
  matterReset: read((repo) => repo.resetMatter()),
  setValley: action((repo, a) => repo.setValley(int(a['startHour'], 'hour', 0, 23), int(a['startMinute'], 'minute', 0, 59), int(a['endHour'], 'hour', 0, 23), int(a['endMinute'], 'minute', 0, 59))),
  disableValley: action((repo) => repo.disableValley()),

  fetchConsumables: read((repo) => repo.fetchConsumables()),
  resetConsumable: action(async (repo, a) => {
    const field = str(a['field'], 'consumable', 64);
    if (!CONSUMABLE_FIELDS.has(field)) throw new UserError('Unknown consumable');
    await repo.resetConsumable(field);
    await repo.fetchConsumables();
  }),
  fetchHistory: read((repo) => repo.fetchCleanHistory()),
  fetchObstaclePhoto: read((repo, a) => {
    const id = str(a['photoId'], 'photo', 32);
    if (!/^[!-~]+$/.test(id)) throw new UserError('Invalid photo id');
    return repo.fetchObstaclePhoto(id);
  }),
  fetchPatrolThumbnails: read((repo, a) => repo.fetchPatrolThumbnails(int(a['taskId'], 'run', 0, 0xffffffff), int(a['x'], 'x', 0, 65535), int(a['y'], 'y', 0, 65535))),
  fetchCleanRecordMap: read(async (repo, a) => toMapDto(await repo.fetchCleanRecordMap(int(a['begin'], 'run', 0, 4_102_444_800)), 0)),
  fetchCleanTimeline: read((repo, a) => repo.fetchCleanTimeline(int(a['begin'], 'run', 0, 4_102_444_800), int(a['end'], 'run', 0, 4_102_444_800))),

  findMe: action((repo) => repo.findMe()),
  rcStart: read((repo) => repo.rcStart()),
  rcMove: read((repo, a) => repo.rcMove(num(a['velocity'], 'velocity', -0.3, 0.3), num(a['omega'], 'turn rate', -3.1416, 3.1416), int(a['durationMs'], 'duration', 100, 5000))),
  rcEnd: action((repo) => repo.rcEnd()),
  gotoTarget: action((repo, a) => repo.gotoTarget(int(a['x'], 'x', 0, MAX_MAP_COORD_MM), int(a['y'], 'y', 0, MAX_MAP_COORD_MM))),
  cleanZones: action((repo, a) => {
    const zones = a['zones'];
    if (!Array.isArray(zones) || zones.length === 0 || zones.length > 10) throw new UserError('Draw between 1 and 10 zones');
    return repo.cleanZones(zones.map((raw) => {
      const z = obj(raw, 'zone');
      const x1 = int(z['x1'], 'zone', 0, MAX_MAP_COORD_MM), y1 = int(z['y1'], 'zone', 0, MAX_MAP_COORD_MM);
      const x2 = int(z['x2'], 'zone', 0, MAX_MAP_COORD_MM), y2 = int(z['y2'], 'zone', 0, MAX_MAP_COORD_MM);
      if (x2 <= x1 || y2 <= y1) throw new UserError('Invalid zone');
      return { x1, y1, x2, y2, times: int(z['times'], 'cleaning count', 1, 3) };
    }));
  }),

  fetchTimers: read((repo) => repo.fetchTimers()),
  createTimer: action((repo, a) => repo.createTimer(int(a['hour'], 'hour', 0, 23), int(a['minute'], 'minute', 0, 59), intList(a['weekdays'], 'days', 0, 6, 7))),
  toggleTimer: action((repo, a) => repo.toggleTimer(str(a['id'], 'schedule', 64))),
  deleteTimer: action((repo, a) => repo.deleteTimer(str(a['id'], 'schedule', 64))),

  fetchRobotSettings: read((repo) => repo.fetchRobotSettings()),
  fetchFeatures: read((repo) => repo.fetchFeatures()),
  setFeature: action((repo, a) => repo.setFeature(str(a['id'], 'option', 64), int(a['value'], 'value', 0, 255))),
  setVolume: action((repo, a) => repo.setVolume(int(a['volume'], 'volume', 0, 100))),
  setChildLock: action((repo, a) => repo.setChildLock(bool(a['locked'], 'child lock'))),
  setLed: action((repo, a) => repo.setLed(bool(a['on'], 'LED'))),
  setCarpetMode: action((repo, a) => repo.setCarpetMode(int(a['mode'], 'carpet mode', 0, 2))),

  fetchDnd: read((repo) => repo.fetchDnd()),
  setDnd: action((repo, a) => repo.setDnd(int(a['startHour'], 'hour', 0, 23), int(a['startMinute'], 'minute', 0, 59), int(a['endHour'], 'hour', 0, 23), int(a['endMinute'], 'minute', 0, 59))),
  disableDnd: action((repo) => repo.disableDnd()),

  fetchFloorMaps: read((repo) => repo.fetchFloorMaps()),
  switchFloor: action((repo, a) => repo.switchFloor(int(a['mapFlag'], 'map', 0, 62))),
  renameFloorMap: action((repo, a) => repo.renameFloorMap(int(a['mapFlag'], 'map', 0, 62), str(a['name'], 'map name', 64))),
  deleteFloorMap: action((repo, a) => repo.deleteFloorMap(int(a['mapFlag'], 'map', 0, 62))),
  startMapping: action((repo) => repo.startMapping()),
  backupFloorMap: action((repo, a) => repo.backupFloorMap(int(a['mapFlag'], 'map', 0, 62))),
  restoreFloorMapBackup: action((repo, a) => repo.restoreFloorMapBackup(int(a['mapFlag'], 'map', 0, 62))),
  setMultiLevel: action((repo, a) => repo.setMultiLevel(bool(a['enabled'], 'multi-level'), a['keepMapFlag'] === null || a['keepMapFlag'] === undefined ? null : int(a['keepMapFlag'], 'map', 0, 62))),
  enableMapSaving: action((repo) => repo.enableMapSaving()),
  setSmartMapSwitching: action((repo, a) => repo.setSmartMapSwitching(bool(a['smart'], 'floor recognition'))),
  saveNewMap: action((repo) => repo.saveNewMap()),

  saveCleanOrder: action(async (repo, a, app, duid) => {
    const order = intList(a['order'], 'order', 0, 255, 64, 1);
    await repo.saveCleanSequence(order);
    // Kept only once the robot has taken the order.
    app.store.setCleanOrder(duid, repo.currentFloorFlag(), order);
  }),
  removeCleanOrder: read(async (repo, _a, app, duid) => {
    app.store.setCleanOrder(duid, repo.currentFloorFlag(), []);
    await repo.refreshStatus();
  }),

  saveMapEdits: action((repo, a) => repo.saveMapEdits(
    zoneList(a['noGoZones'], 'NO_GO', 17),
    wallList(a['walls'], 34),
    zoneList(a['carpets'], 'CARPET', 64),
    zoneList(a['thresholds'], 'THRESHOLD', 64),
  )),
  splitRoom: action((repo, a) => repo.splitRoom(int(a['segment'], 'room', 0, 255), point(a['a'], 'line'), point(a['b'], 'line'))),
  mergeRooms: action((repo, a) => repo.mergeRooms(int(a['a'], 'room', 0, 255), int(a['b'], 'room', 0, 255))),
  setFloorMaterial: action(async (repo, a) => {
    const material = oneOf(a['material'], 'floor type', [FloorMaterial.DEFAULT, FloorMaterial.WOOD, FloorMaterial.TILE] as const);
    const direction = a['direction'] === null || a['direction'] === undefined ? null : oneOf(a['direction'], 'direction', [0, 90] as const);
    return { confirmed: await repo.setFloorMaterial(int(a['segment'], 'room', 0, 255), material, direction) };
  }),
  renameRoom: action((_repo, a, app, duid) => app.renameRoom(duid, int(a['segment'], 'room', 0, 255), str(a['name'], 'room name', 64))),
  setRoomType: action((_repo, a, app, duid) => app.setRoomType(duid, int(a['segment'], 'room', 0, 255), int(a['tag'], 'room type', 0, 255))),

  fetchRoutines: read((_repo, _a, app, duid) => app.routines(duid)),
  runRoutine: action((_repo, a, app) => app.runRoutine(int(a['id'], 'routine', 0, Number.MAX_SAFE_INTEGER), str(a['name'], 'routine', 200))),

  fetchFurnitureSupport: read((repo) => repo.fetchFurnitureSupport()),
  loadFurnitureEditor: read(async (repo) => {
    const snap = await repo.loadFurnitureEditor();
    return { map: toMapDto(snap.map, 0), support: snap.support };
  }),
  saveFurnitureEdits: read(async (repo, a) => {
    const snap = await repo.saveFurnitureEdits(furnitureList(a['items']));
    return { map: toMapDto(snap.map, 0), support: snap.support };
  }),

  cameraRpc: read(async (repo, a) => {
    if (!cameraShowsEntry(cameraModelSupport(repo.info.model))) throw new UserError('This robot has no supported camera');
    const method = str(a['method'], 'method', 64);
    if (!CAMERA_METHODS.has(method)) throw new UserError('Not a camera command');
    const params = a['params'] ?? [];
    const okShape = Array.isArray(params) ? params.length === 0 : typeof params === 'object' && params !== null;
    if (!okShape) throw new UserError('Invalid camera parameters');
    for (const v of Object.values(params as object)) {
      const fine = typeof v === 'string' ? v.length <= 65_536 : typeof v === 'boolean' || (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 100);
      if (!fine) throw new UserError('Invalid camera parameters');
    }
    const resp = await repo.session.sendCommandRaw(method, params as Record<string, string>);
    return { result: resp.result, error: resp.error };
  }),
  /** The live view's driving, Go, dock and cleaning controls (CameraMotionController.kt): the tested model only. */
  cameraControl: read(async (repo, a) => {
    if (!cameraAllowsRobotControls(cameraModelSupport(repo.info.model))) throw new UserError('Video controls are only available on the tested camera model');
    const method = str(a['method'], 'method', 64);
    if (!CAMERA_CONTROL_METHODS.has(method)) throw new UserError('Not a video control command');
    let params: JsonValue = [];
    if (method === 'app_rc_move') {
      const m = obj(Array.isArray(a['params']) ? a['params'][0] : null, 'movement');
      params = [{
        velocity: num(m['velocity'], 'velocity', -0.3, 0.3), omega: num(m['omega'], 'turn', -1.1, 1.1),
        duration: int(m['duration'], 'duration', 0, 3_000), seqnum: int(m['seqnum'], 'sequence', 0, 1_000_000),
      }];
    } else if (method === 'app_goto_target') {
      const p = Array.isArray(a['params']) ? a['params'] : [];
      params = [int(p[0], 'x', 0, MAX_MAP_COORD_MM), int(p[1], 'y', 0, MAX_MAP_COORD_MM)];
    } else if (a['params'] !== undefined && !(Array.isArray(a['params']) && a['params'].length === 0)) {
      throw new UserError('Invalid video control parameters');
    }
    const resp = await repo.session.sendCommandRaw(method, params, { timeoutMs: cameraControlTimeoutMs(method) });
    return { result: resp.result, error: resp.error };
  }),
};

export async function runCall(app: App, duid: string, name: string, args: Args): Promise<unknown> {
  const call = Object.prototype.hasOwnProperty.call(CALLS, name) ? CALLS[name] : undefined;
  if (!call) throw new UserError(`Unknown action: ${name}`);
  const repo = app.repository(duid);
  const result = await call.run(repo, args, app, duid);
  if (call.refreshAfter) await repo.refreshStatus();
  return result ?? null;
}
