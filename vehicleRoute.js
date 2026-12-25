// "운행 순서·지도" 보기 (모바일 화면): 지금 시간표를 호차별 한 바퀴 단위로 묶어 타고 내리는 순서대로 늘어놓는다.
//
// 한 바퀴(L시대) = (L−1)시 수업을 마친 아이 하차 → (L+1)시 수업 아이 승차.
//   · 승차 호차·시각은 시간표에 적힌 값 그대로다. 새로 계산하지 않는다.
//   · 하차는 시간표에 시각이 없다. 승차도 하는 정류장이면 그때 같이 내리고,
//     하차만 하는 정류장은 지도 핀 거리로 가장 덜 돌아가는 자리에 끼운 "계산값"이다 (autoDispatch.routeDrops).
//     맞춰 볼 기록이 없는 값이므로 화면에 "약"으로 표시한다. 최종 순서는 차량 선생님이 정한다.
// 읽기만 한다. 시간표를 바꾸지 않는다.
import { UNASSIGNED, formatTime, routeDrops, splitPlace, toRecord, train } from './autoDispatch.js';

/** 정류장 핀(stopPins.gagyeong.js)이 가경점 것이라 가경점만 연다. */
export const ROUTE_MAP_BRANCHES = Object.freeze(['가경동']);

/** 연습용 데이터베이스이거나 VITE_VEHICLE_ROUTE_MAP=1 로 켠 경우에만, 정해 둔 지점에서 보인다. */
export const isRouteMapEnabled = ({ practice = false, flag = '', branch = '' } = {}) =>
  (practice === true || flag === '1') && ROUTE_MAP_BRANCHES.includes(branch);

const VEHICLE_OK = /^\d호$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** 핀 파일 → 계산용 좌표. '의심' 핀은 순서 계산에 쓰지 않는다. */
export const pinsToGeo = pins => ({
  academy: pins?.academy || null,
  pos: Object.fromEntries(Object.entries(pins?.stops || {}).filter(([, s]) => s.at && !s.suspect).map(([name, s]) => [name, s.at])),
});

/** 지도에 찍을 자리: 문 핀 → 단지 핀. 없으면 null. */
export const pinFor = (pins, stop, gate = '') => {
  const s = pins?.stops?.[stop];
  if (!s) return null;
  const at = (gate && s.gates?.[gate]) || s.at;
  return at ? { at, suspect: Boolean(s.suspect) && !(gate && s.gates?.[gate]) } : null;
};

/** 지금 시간표 전체(모든 요일)로 정류장 사이 이동 시간을 배운다. 하차를 끼울 자리를 고르는 데만 쓴다. */
export const buildRouteModel = ({ schedule, days, pins }) => {
  const records = [];
  days.forEach((day, index) => {
    const date = `2000-01-${String(index + 1).padStart(2, '0')}`;
    for (const entry of schedule?.[day] || []) {
      const record = entry ? toRecord(entry, date) : null;
      if (record && VEHICLE_OK.test(record.pickupVehicle || '')) records.push(record);
    }
  });
  const geo = pinsToGeo(pins);
  const model = train(records, '2000-02-01', geo.academy ? geo : null);
  // 직선 거리 → 이동 분 환산. 한 주 시간표로는 맞출 기록이 모자라므로, 핀 파일에 같이 들어 있는
  // "지난 시간표 전체에서 맞춘 값"(pace: 기본 a분 + 1km당 b분)을 쓴다. 그 값이 없을 때만 이번 시간표로 맞춘 값을 쓴다.
  const pace = pins?.pace;
  if (geo.academy && Number.isFinite(pace?.a) && Number.isFinite(pace?.b)) {
    model.geo = { pos: new Map(Object.entries(geo.pos)), academy: geo.academy, a: pace.a, b: pace.b, n: pace.n || 0 };
  } else if (model.geo && !(Number.isFinite(model.geo.a) && Number.isFinite(model.geo.b))) {
    model.geo = null; // 구간이 모두 같은 거리인 경우 등: 핀 계산을 쓰지 않는다
  }
  return model;
};

const mostCommon = values => {
  const counts = new Map();
  for (const v of values) counts.set(v, (counts.get(v) || 0) + 1);
  let best = '';
  for (const [v, n] of counts) if (n > (counts.get(best) || 0)) best = v;
  return best;
};

/**
 * entries: 그 요일 시간표 항목들. date: 보는 날짜('YYYY-MM-DD'). model: buildRouteModel 결과.
 * absenceType(entry) → '결석' | '승차없음' | '하차없음' | '' (그 날짜 기준).
 * → [{ hour, vehicle, visits: [{ t, time, estimated, stop, gate, people: [{ id, name, slot, kind, makeup }] }],
 *      loose: [{ ...사람, kind, place, why }], absent: [{ ...사람, kind, why }], flags, dropCount, pickCount }]
 */
export const buildRuns = ({ entries, date, model, absenceType = _entry => '' }) => {
  const runs = new Map();
  const runOf = (hour, vehicle) => {
    const k = `${hour}|${vehicle}`;
    if (!runs.has(k)) runs.set(k, { hour, vehicle, picks: [], drops: [], absent: [] });
    return runs.get(k);
  };
  for (const entry of entries || []) {
    if (!entry) continue;
    if (ISO_DATE.test(entry.startDate || '') && entry.startDate > date) continue; // 아직 시작 전
    if (ISO_DATE.test(entry.endDate || '') && entry.endDate < date) continue; // 마지막 탑승일이 지남
    const record = toRecord(entry, date);
    if (!record) continue;
    const off = absenceType(entry);
    const [pickupRaw, dropoffRaw] = splitPlace(entry.location);
    const person = { id: entry.id, name: entry.name || '', slot: entry.slot || '', makeup: Boolean(entry.isBogang) };
    if (record.hasPickup) {
      const vehicle = VEHICLE_OK.test(record.pickupVehicle || '') ? record.pickupVehicle : UNASSIGNED;
      const item = { ...person, kind: '승차', stop: record.pickup, gate: record.pickupGate || '', place: String(pickupRaw || '').trim(), t: record.pickupTime };
      const run = runOf(record.start / 60 - 1, vehicle);
      if (off === '결석' || off === '승차없음') run.absent.push({ ...item, why: off });
      else run.picks.push(item);
    }
    if (record.hasDropoff) {
      const vehicle = VEHICLE_OK.test(record.dropoffVehicle || '') ? record.dropoffVehicle : UNASSIGNED;
      const item = { ...person, kind: '하차', stop: record.dropoff, gate: record.dropoffGate || '', place: String(dropoffRaw || '').trim(), t: null };
      const run = runOf(record.start / 60 + 1, vehicle);
      if (off === '결석' || off === '하차없음') run.absent.push({ ...item, why: off });
      else run.drops.push(item);
    }
  }

  const out = [];
  for (const run of runs.values()) {
    const base = run.hour * 60;
    const visits = new Map();
    const loose = [];
    const flags = [];
    const visit = (t, stop, estimated, item) => {
      const k = `${Math.round(t)}|${stop}`;
      if (!visits.has(k)) visits.set(k, { t, stop, estimated, items: [] });
      const v = visits.get(k);
      v.estimated = v.estimated && estimated;
      v.items.push(item);
    };
    const pickTime = new Map(); // 정류장 → 가장 이른 승차 시각
    for (const item of run.picks) {
      if (!item.stop || item.t === null) { loose.push({ ...item, why: item.stop ? '승차 시각 없음' : '장소를 읽지 못함' }); continue; }
      visit(item.t, item.stop, false, item);
      if (!pickTime.has(item.stop) || item.t < pickTime.get(item.stop)) pickTime.set(item.stop, item.t);
    }
    const anchorMap = new Map();
    for (const item of run.picks) if (item.stop && item.t !== null) anchorMap.set(`${item.t}|${item.stop}`, [item.t, item.stop]);
    const anchors = [...anchorMap.values()].sort((a, b) => a[0] - b[0] || (a[1] < b[1] ? -1 : 1));

    const dropTime = new Map();
    const insert = [];
    for (const stop of new Set(run.drops.filter(item => item.stop).map(item => item.stop))) {
      if (pickTime.has(stop)) dropTime.set(stop, pickTime.get(stop)); // 승차도 하는 정류장이면 그때 같이 내린다
      else insert.push(stop);
    }
    const computed = new Set();
    if (insert.length && model?.geo) {
      const result = routeDrops(model, base, anchors, insert);
      for (const [stop, t] of result.times) { dropTime.set(stop, t); computed.add(stop); }
      const unknown = insert.filter(stop => !model.geo.pos.has(stop)).length;
      if (unknown) flags.push(`위치를 모르는 하차 정류장 ${unknown}곳 (순서 확인)`);
      if (result.tight) flags.push(`하차가 다음 승차 전에 ${result.tight}분 모자람 (순서 확인)`);
    }
    for (const item of run.drops) {
      if (!item.stop) loose.push({ ...item, why: '장소를 읽지 못함' });
      else if (!dropTime.has(item.stop)) loose.push({ ...item, why: '하차 순서를 계산하지 못함' });
      else visit(dropTime.get(item.stop), item.stop, computed.has(item.stop), item);
    }
    const ordered = [...visits.values()].sort((a, b) => a.t - b.t || (a.stop < b.stop ? -1 : 1));
    out.push({
      hour: run.hour,
      vehicle: run.vehicle,
      visits: ordered.map(v => ({
        t: v.t,
        time: formatTime(v.t),
        estimated: v.estimated,
        stop: v.stop,
        gate: mostCommon(v.items.map(item => item.gate)),
        people: [...v.items].sort((a, b) => (a.kind === b.kind ? 0 : a.kind === '하차' ? -1 : 1))
          .map(({ id, name, slot, kind, makeup, gate }) => ({ id, name, slot, kind, makeup, gate })),
      })),
      loose: loose.map(({ id, name, slot, kind, makeup, place, why }) => ({ id, name, slot, kind, makeup, place, why })),
      absent: run.absent.map(({ id, name, slot, kind, why }) => ({ id, name, slot, kind, why })),
      flags,
      dropCount: run.drops.length,
      pickCount: run.picks.length,
    });
  }
  return out.sort((a, b) => a.hour - b.hour || (a.vehicle < b.vehicle ? -1 : a.vehicle > b.vehicle ? 1 : 0));
};

/** 'L시대' 안내 글: 어느 수업 아이들이 내리고 타는지. */
export const runLabel = (hour, dropCount, pickCount) => {
  const h12 = h => (h % 12) || 12;
  const parts = [
    dropCount ? `${h12(hour - 1)}시 수업을 마친 아이 하차 ${dropCount}명` : '하차 없음',
    pickCount ? `${h12(hour + 1)}시 수업 아이 승차 ${pickCount}명` : '승차 없음',
  ];
  return `${hour}시대 운행 · ${parts.join(' → ')}`;
};
