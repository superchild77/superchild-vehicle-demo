// 자동 배차 초안 (테스트 단계). React·Firebase 없이 계산만 한다. 저장하거나 문자를 보내지 않는다.
//
// 한 바퀴(L시대) = (L-1)시 수업 하차 + (L+1)시 수업 승차.
//   예) 16시대: 3시 수업 하차 → 5시 수업 승차.
// 지난 시간표 기록에서 "그 정류장에 주로 가는 호차"와 "평소 태우는 시각"을 배워 새 명단에 적용한다.
// 결과는 차량 선생님 검토용 초안이다. 하차 순서와 시각은 기록에 없어 가정으로 계산한다.
// 지도 핀(정류장 좌표)을 주면 하차만 하는 정류장을 한 바퀴 동선에 끼워 시각을 정한다. 핀이 없으면 예전 가정 방식.

export const DEPART_MINUTE = 3; // 하차 차량 출발: 매 시 02~05분
export const ARRIVE_BY_MINUTE = 52; // 50~52분 사이 도착
export const ACADEMY_LEG_MINUTES = 4; // 출발 직후 첫 하차까지. 기록으로 배울 수 없는 가정값
export const RECENT_DAYS = 35; // 호차·평소 시각은 최근 5주를 먼저 본다
export const UNASSIGNED = '미정';
// 하차 동선(지도 핀이 있을 때). 맞춰 볼 하차 기록이 없어 정한 가정값이다.
export const RIDE_WEIGHT = 0.1; // 하차를 1분 늦추는 것 = 0.1분 돌아가는 것
export const OVER_WEIGHT = 10; // 다음 승차 시각이나 52분 도착을 1분 넘기는 것 = 10분 돌아가는 것
export const FAST_KMH = 40; // 핀 사이 직선 거리 ÷ 시간표상 이동 시간이 이보다 빠르면 그 시간표 값은 안 믿는다
export const FAST_MIN_KM = 0.8; // 위 판단은 이 거리 이상 구간에만 쓴다
export const ACADEMY = '학원';

// ───────── 정류장 이름 정리 ─────────

const GATES = ['맘스테이션', '스테이션정문', '스테이션출구', '스테이션', '정문안쪽', '정문앞', '정문', '후문', '쪽문', '동문',
  '출구', '입구', '버스베이', '승강장', '앞', '맞은편'];

// 체험 화면용: 정류장 이름 정리표는 넣지 않았다
const ALIASES = {};
const JUNK = new Set(['정문', '선탑', '시간안내', '는출구', '원하심', '시길건너주세요']);

const stripEdges = text => text.replace(/^[/ ]+|[/ ]+$/g, '');

/** '승차 A / 하차 B', '승차만/A', '하차만/B', 'A/하차.B'(배차 화면이 저장하는 표기), 'A' → [승차 장소 원문, 하차 장소 원문] */
export const splitPlace = place => {
  const text = String(place || '').replaceAll('／', '/').trim();
  if (!text) return [null, null];
  if (!text.includes('승차') && !text.includes('하차')) {
    const first = text.split('/')[0];
    return [first, first];
  }
  const board = /승차\s*(?:만)?\s*[/:]?\s*([^/]+?)(?:\s*\/\s*하차|\s+하차|$)/.exec(text);
  const drop = /하차\s*(?:만)?\s*[/:.]?\s*([^/]+)$/.exec(text);
  let pickup = board && !text.startsWith('하차') ? board[1] : null;
  let dropoff = drop ? drop[1] : null;
  if (!text.includes('승차') && !text.startsWith('하차')) {
    // 'A/하차.B': 승·하차 장소가 다를 때 배차 화면이 저장하는 표기. 앞쪽이 승차 장소다
    const app = /^([^/]+?)\s*\/\s*하차/.exec(text);
    if (app) pickup = app[1];
  }
  if (text.startsWith('승차만')) dropoff = null;
  if (text.startsWith('하차만')) pickup = null;
  return [pickup, dropoff];
};

/** 장소 원문 하나 → [정류장, 세부 위치]. 읽을 수 없으면 [null, null]. 동호수·전화번호·보호자 호칭은 지운다. */
export const canonStop = raw => {
  if (!raw) return [null, null];
  let s = String(raw).replace(/\d+\s*동\s*\d*\s*호?|\d+\s*호/g, '').replace(/[()[\]·.,）（]/g, ' ');
  s = stripEdges(s.replace(/\s+/g, ''));
  s = s.replace(/\d{2,4}-\d{3,4}(-\d{4})?/g, '');
  s = s.replace(/(아버님|어머님|할머니|할아버지).*/, '');
  s = s.replace(/(당분간자가등하원|하차차?|선탑|\/.*)$/, '').replaceAll('아파트', '');
  s = s.replace(/아이파크(\d)단지/g, '아이파크$1차');
  let gate = '';
  for (let round = 0; round < 2; round += 1) {
    for (const g of GATES) {
      if (s.endsWith(g) && s.length > g.length + 1) {
        gate = gate || g;
        s = s.slice(0, -g.length);
        break;
      }
    }
    s = s.replace(/(GS25시|GS|cu|CU|편의점|세븐일레븐|투썸|국민cd기|크린토피아|그린마트|홈마트|고마운할인마트).*$/, '') || s;
  }
  if (s.startsWith('가경아이파크')) s = s.slice(2);
  s = Object.hasOwn(ALIASES, s) ? ALIASES[s] : s;
  if (s.length < 2 || JUNK.has(s) || s.startsWith('4월') || /^[^\p{L}\p{M}_]+$/u.test(s)) return [null, null];
  return [s, gate];
};

// ───────── 시각 ─────────

/** '2시' → 14:00(분). 9~12시는 오전(토요일·방특). */
export const classStart = slot => {
  const match = /^\s*(\d+)\s*시/.exec(String(slot || ''));
  if (!match) return null;
  const hour = Number(match[1]);
  return (hour < 9 ? hour + 12 : hour) * 60;
};

/** '2:25' → 분. 오전·오후 표기가 없어 수업 시작 직전에 가장 가까운 쪽으로 읽는다. */
export const parseTime = (text, start = null) => {
  const match = /^\s*(\d{1,2})\s*:\s*(\d{2})/.exec(String(text || ''));
  if (!match) return null;
  const hour = Number(match[1]) % 12;
  const minute = Number(match[2]);
  const candidates = [hour * 60 + minute, (hour + 12) * 60 + minute];
  if (start === null) return hour < 9 ? candidates[1] : candidates[0];
  const before = candidates.filter(c => start - c >= 0 && start - c <= 180);
  if (before.length) return before.reduce((best, c) => (start - c < start - best ? c : best));
  return candidates.reduce((best, c) => (Math.abs(start - c) < Math.abs(start - best) ? c : best));
};

/** 분 → '4:25' (오후는 12시간 표기, 시간표와 같은 모양) */
export const formatTime = minutes => {
  if (minutes === null || minutes === undefined) return '';
  const m = Math.round(minutes);
  const hour = Math.floor(m / 60);
  return `${m >= 780 ? hour - 12 : hour}:${String(m % 60).padStart(2, '0')}`;
};

export const normalizeVehicle = value => {
  const match = /(\d)\s*호/.exec(String(value || ''));
  return match ? `${match[1]}호` : String(value || '').trim();
};

// ───────── 시간표 한 줄 → 계산용 기록 ─────────

const VEHICLE_NOTE = /(승차|하차)\s*[:：/]?\s*(\d)\s*호/g;

/**
 * 시간표 항목(slot, vehicle, time, location, note, ridePart) + 날짜('YYYY-MM-DD') → 기록.
 * 이름·전화번호는 받지 않는다. 수업 시각을 읽을 수 없으면 null.
 */
export const toRecord = (entry, date) => {
  const start = classStart(entry?.slot);
  if (start === null) return null;
  const vehicle = normalizeVehicle(entry.vehicle);
  const timeText = String(entry.time || '').trim();
  const place = String(entry.location || '');
  const [pickupRaw, dropoffRaw] = splitPlace(place);
  const dropOnly = entry.ridePart === 'dropoff' || timeText.startsWith('하차') || /^\s*하차/.test(place);
  const hasPickup = Boolean(pickupRaw) && !dropOnly && entry.ridePart !== 'dropoff';
  const hasDropoff = Boolean(dropoffRaw) && entry.ridePart !== 'pickup';
  const [pickup, pickupGate] = hasPickup ? canonStop(pickupRaw) : [null, null];
  const [dropoff, dropoffGate] = hasDropoff ? canonStop(dropoffRaw) : [null, null];
  let dropoffVehicle = vehicle;
  if (hasPickup && hasDropoff) {
    // 한 줄에 승·하차가 다 있을 때만 "하차: 3호" 메모로 하차 호차를 바꾼다
    for (const match of `${entry.note || ''} ${place}`.matchAll(VEHICLE_NOTE)) {
      if (match[1] === '하차') dropoffVehicle = `${match[2]}호`;
    }
  }
  return {
    date, start, pickup, pickupGate, pickupTime: parseTime(timeText, start), pickupVehicle: vehicle,
    dropoff, dropoffGate, dropoffVehicle, hasPickup, hasDropoff,
  };
};

// ───────── 배우기 ─────────

const median = values => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};
const key = (...parts) => parts.join('|');
const push = (map, k, value) => { if (!map.has(k)) map.set(k, []); map.get(k).push(value); };
const count = (map, k, vehicle) => {
  if (!map.has(k)) map.set(k, new Map());
  const counter = map.get(k);
  counter.set(vehicle, (counter.get(vehicle) || 0) + 1);
};
const medians = (map, atLeast) => new Map([...map].filter(([, v]) => v.length >= atLeast).map(([k, v]) => [k, median(v)]));
const addDays = (date, days) => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

/** 두 좌표 [위도, 경도] 사이 직선 거리(km) */
export const distanceKm = (a, b) => {
  const rad = degrees => degrees * Math.PI / 180;
  const [p1, p2, dl] = [rad(a[0]), rad(b[0]), rad(b[1] - a[1])];
  const x = Math.sin((p2 - p1) / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 2 * 6371.0 * Math.asin(Math.sqrt(x));
};

const tooFast = (km, minutes) => km >= FAST_MIN_KM && km / (minutes / 60) > FAST_KMH;

/**
 * 핀 사이 직선 거리(km) → 이동 분. 과거 시간표의 "다음 정류장까지 걸린 분"에 직선을 맞춘다 (타고 내리는 시간 포함).
 * geo: { academy: [위도, 경도], pos: { 정류장: [위도, 경도] } }. 맞출 구간이 20개 미만이면 null.
 */
const fitGeo = (edge, geo) => {
  const pos = new Map(Object.entries(geo.pos || {}));
  const points = [];
  for (const [pair, minutes] of [...edge].sort((x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0))) {
    const [a, b] = pair.split('|');
    if (!pos.has(a) || !pos.has(b)) continue;
    const km = distanceKm(pos.get(a), pos.get(b));
    if (!tooFast(km, minutes)) points.push([km, minutes]);
  }
  const n = points.length;
  if (n < 20) return null;
  let [sx, sy, sxx, sxy] = [0, 0, 0, 0];
  for (const [km, minutes] of points) { sx += km; sy += minutes; sxx += km * km; sxy += km * minutes; }
  const slope = (n * sxy - sx * sy) / (n * sxx - sx * sx);
  return { pos, academy: geo.academy, a: (sy - slope * sx) / n, b: slope, n };
};

/**
 * asOf('YYYY-MM-DD') 이전 기록만으로 배운다. 호차·평소 시각은 최근 5주와 전체 두 벌, 이동 시간은 전체.
 * geo(지도 핀)를 주면 핀 거리로 이동 시간을 추정하는 식도 맞춘다.
 */
export const train = (records, asOf, geo = null) => {
  const recentFrom = addDays(asOf, -RECENT_DAYS);
  const emptyScope = () => ({ car: new Map(), carStop: new Map(), dcar: new Map(), dcarStop: new Map(), off3: new Map(), off2: new Map() });
  const model = { recent: emptyScope(), all: emptyScope() };
  const offAny = new Map();
  const runs = new Map();
  for (const r of records) {
    if (r.date >= asOf) continue;
    const timed = r.pickup && r.pickupTime !== null;
    const offset = timed ? r.start - r.pickupTime : null;
    for (const scope of r.date >= recentFrom ? ['recent', 'all'] : ['all']) {
      const m = model[scope];
      if (timed) {
        count(m.car, key(r.pickup, r.start), r.pickupVehicle);
        count(m.carStop, r.pickup, r.pickupVehicle);
        if (offset > 0 && offset <= 90) {
          push(m.off3, key(r.pickupVehicle, r.pickup, r.start), offset);
          push(m.off2, key(r.pickupVehicle, r.pickup), offset);
        }
      }
      if (r.dropoff) {
        count(m.dcar, key(r.dropoff, r.start), r.dropoffVehicle);
        count(m.dcarStop, r.dropoff, r.dropoffVehicle);
      }
    }
    if (timed) {
      if (offset > 0 && offset <= 90) push(offAny, r.pickup, offset);
      const runKey = key(r.date, r.pickupVehicle, r.start);
      if (!runs.has(runKey)) runs.set(runKey, { start: r.start, visits: new Map() });
      runs.get(runKey).visits.set(key(r.pickupTime, r.pickup), [r.pickupTime, r.pickup]);
    }
  }
  const edges = new Map();
  const lastMinutes = new Map();
  const gaps = [];
  for (const { start, visits } of runs.values()) {
    const ordered = [...visits.values()].sort((a, b) => a[0] - b[0] || (a[1] < b[1] ? -1 : 1));
    const seq = [];
    for (const visit of ordered) if (!seq.length || seq.at(-1)[1] !== visit[1]) seq.push(visit);
    for (let i = 0; i + 1 < seq.length; i += 1) {
      const gap = seq[i + 1][0] - seq[i][0];
      if (gap > 0 && gap <= 20) { push(edges, key(seq[i][1], seq[i + 1][1]), gap); gaps.push(gap); }
    }
    push(lastMinutes, seq.at(-1)[1], seq.at(-1)[0] - (start - 60));
  }
  for (const m of [model.recent, model.all]) { m.off3 = medians(m.off3, 2); m.off2 = medians(m.off2, 2); }
  model.offAny = medians(offAny, 2);
  model.edge = medians(edges, 3);
  model.legDefault = gaps.length ? median(gaps) : 3;
  // 학원까지 걸리는 시간은 마지막 정류장마다 다르고 기록에 도착 시각이 없다. 대신 "그 정류장이 마지막이던 날
  // 평소 가장 늦게 태운 분(상위 10%)"을 한계로 삼아, 그보다 늦으면 50~52분 도착이 위험하다고 본다.
  model.lastLimit = new Map([...lastMinutes].filter(([, v]) => v.length >= 5)
    .map(([stop, v]) => [stop, [...v].sort((a, b) => a - b)[Math.floor(v.length * 0.9)]]));
  model.geo = geo ? fitGeo(model.edge, geo) : null;
  return model;
};

const mostUsed = counter => {
  if (!counter || !counter.size) return null;
  let best = null;
  for (const vehicle of [...counter.keys()].sort()) if (best === null || counter.get(vehicle) > counter.get(best)) best = vehicle;
  return best;
};

/** kind: 'car'(승차) | 'dcar'(하차). 최근 기록 → 전체 기록 순으로 그 정류장에 주로 가는 호차. */
export const pickVehicle = (model, kind, stop, start) => {
  for (const scope of ['recent', 'all']) {
    const found = mostUsed(model[scope][kind].get(key(stop, start))) || mostUsed(model[scope][`${kind}Stop`].get(stop));
    if (found) return found;
  }
  return null;
};

/** 그 호차가 그 정류장에서 수업 시작 몇 분 전에 태우는지 (평소 값). 모르면 null. */
export const usualOffset = (model, vehicle, stop, start) => {
  for (const scope of ['recent', 'all']) {
    const found = model[scope].off3.get(key(vehicle, stop, start)) ?? model[scope].off2.get(key(vehicle, stop));
    if (found !== undefined) return found;
  }
  return model.offAny.get(stop) ?? null;
};

const leg = (model, a, b, unknown = null) => {
  if (a === b) return 0;
  const found = model.edge.get(key(a, b)) ?? model.edge.get(key(b, a));
  return found ?? (unknown === null ? model.legDefault : unknown);
};

/**
 * a→b 이동 분. ACADEMY 는 학원. 과거 시간표 구간이 있으면 그 값, 핀 거리와 크게 어긋나거나 없으면 핀 거리 추정, 둘 다 없으면 null.
 */
export const tripMinutes = (model, a, b) => {
  if (a === b) return 0;
  const geo = model.geo;
  const at = stop => (geo ? (stop === ACADEMY ? geo.academy : geo.pos.get(stop)) : undefined);
  const [pa, pb] = [at(a), at(b)];
  const km = pa && pb ? distanceKm(pa, pb) : null;
  const recorded = model.edge.get(key(a, b)) ?? model.edge.get(key(b, a));
  if (recorded !== undefined && !(km !== null && tooFast(km, recorded))) return recorded;
  return km !== null ? geo.a + geo.b * km : null;
};

/**
 * 하차만 하는 정류장을 한 바퀴 동선(학원 → 정류장들 → 학원)에 끼운다.
 * anchors: [[시각, 정류장]] 시각이 이미 정해진 정류장(시각순). stops: 끼울 하차 정류장.
 * 정류장마다 "가장 덜 돌아가고, 너무 늦게 내리지 않고, 다음 승차·52분 도착을 넘기지 않는" 자리를 고른다.
 * → { times: Map(정류장 → 시각), tight(모자란 분), eta(학원 도착 예상), km(동선 직선 길이) }
 */
export const routeDrops = (model, base, anchors, stops) => {
  const depart = base + DEPART_MINUTE;
  const far = model.legDefault + 1;
  const T = (a, b) => tripMinutes(model, a, b) ?? (a === ACADEMY || b === ACADEMY ? ACADEMY_LEG_MINUTES : far);
  const retime = route => { // 끼운 정류장 시각을 앞에서부터 채우고, 허용 시각(limit)을 넘긴 분을 돌려준다
    let over = 0;
    for (let i = 1; i < route.length; i += 1) {
      const arrive = route[i - 1].t + T(route[i - 1].stop, route[i].stop);
      if (!route[i].fixed) route[i].t = arrive;
      if (route[i].limit !== null) over += Math.max(0, arrive - route[i].limit);
    }
    return over;
  };
  // 허용 시각 = "정해진 시각"과 "하차를 끼우기 전에도 어차피 닿던 시각" 중 늦은 쪽 → 원래 빠듯하던 구간 탓을 하차에 돌리지 않는다
  let route = [
    { stop: ACADEMY, t: depart, fixed: true, limit: null },
    ...anchors.map(([t, stop]) => ({ stop, t, fixed: true, limit: t })),
    { stop: ACADEMY, t: null, fixed: false, limit: base + ARRIVE_BY_MINUTE },
  ];
  for (let i = 1; i < route.length; i += 1) {
    const arrive = route[i - 1].t + T(route[i - 1].stop, route[i].stop);
    if (!route[i].fixed) route[i].t = arrive;
    route[i].limit = Math.max(route[i].limit, arrive);
  }
  const todo = [...new Set(stops)];
  const less = (x, y) => x[0] < y[0] || (x[0] === y[0] && (x[1] < y[1] || (x[1] === y[1] && x[2] < y[2])));
  while (todo.length) {
    let best = null;
    for (const stop of todo) {
      for (let i = 0; i + 1 < route.length; i += 1) {
        const trial = route.map(node => ({ ...node }));
        trial.splice(i + 1, 0, { stop, t: null, fixed: false, limit: null });
        const over = retime(trial);
        const [a, b] = [route[i].stop, route[i + 1].stop];
        const cost = T(a, stop) + T(stop, b) - T(a, b) + RIDE_WEIGHT * (trial[i + 1].t - depart) + OVER_WEIGHT * over;
        const rank = [cost, i, stop];
        if (best === null || less(rank, best.rank)) best = { rank, trial, stop };
      }
    }
    route = best.trial;
    todo.splice(todo.indexOf(best.stop), 1);
  }
  retime(route);
  // 다음 고정 시각을 넘긴 묶음은 그 사이에 들어가도록 시각을 줄여 넣는다 (경고는 따로 붙인다)
  let short = 0;
  let i = 1;
  while (i < route.length) {
    if (route[i].fixed) { i += 1; continue; }
    let j = i;
    while (!route[j].fixed && j < route.length - 1) j += 1;
    if (route[j].fixed) {
      const from = route[i - 1].t;
      const arrive = route[j - 1].t + T(route[j - 1].stop, route[j].stop);
      if (arrive > route[j].t) {
        short += Math.max(0, arrive - route[j].limit);
        const scale = Math.max(0, route[j].t - from) / (arrive - from);
        for (const node of route.slice(i, j)) node.t = from + (node.t - from) * scale;
      }
    }
    i = j + 1;
  }
  const geo = model.geo;
  const points = geo ? route.map(node => (node.stop === ACADEMY ? geo.academy : geo.pos.get(node.stop))).filter(Boolean) : [];
  let km = 0;
  for (let k = 0; k + 1 < points.length; k += 1) km += distanceKm(points[k], points[k + 1]);
  return {
    times: new Map(route.filter(node => !node.fixed && node.stop !== ACADEMY).map(node => [node.stop, node.t])),
    // 이동 시간 추정 오차가 1분 안팎이라 그 정도는 모자란 것으로 치지 않는다
    tight: short >= 1.5 ? Math.floor(short + 0.5) : 0,
    eta: route.at(-1).t,
    km,
  };
};

// ───────── 하루 초안 ─────────

/**
 * roster: [{ id, start, pickup, dropoff }] (정류장 이름, 없으면 null)
 * → { riders: Map(id → { pickupVehicle, pickupTime, pickupOrder, dropoffVehicle, dropoffTime, dropoffOrder }), loops: [...] }
 */
export const planDay = (model, roster) => {
  const loops = new Map();
  const riders = new Map(roster.map(r => [r.id, {}]));
  const loopOf = (hour, vehicle) => {
    const k = key(hour, vehicle);
    if (!loops.has(k)) loops.set(k, { hour, vehicle, drop: [], pick: [] });
    return loops.get(k);
  };
  for (const r of roster) {
    if (r.pickup) {
      const vehicle = pickVehicle(model, 'car', r.pickup, r.start) || UNASSIGNED;
      riders.get(r.id).pickupVehicle = vehicle;
      loopOf(r.start / 60 - 1, vehicle).pick.push(r);
    }
    if (r.dropoff) {
      const vehicle = pickVehicle(model, 'dcar', r.dropoff, r.start) || pickVehicle(model, 'car', r.dropoff, r.start) || UNASSIGNED;
      riders.get(r.id).dropoffVehicle = vehicle;
      loopOf(r.start / 60 + 1, vehicle).drop.push(r);
    }
  }
  const summary = [];
  const ordered = [...loops.values()].sort((a, b) => a.hour - b.hour || (a.vehicle < b.vehicle ? -1 : a.vehicle > b.vehicle ? 1 : 0));
  for (const loop of ordered) {
    const base = loop.hour * 60;
    const start = (loop.hour + 1) * 60;
    const flags = [];
    const usual = stop => usualOffset(model, loop.vehicle, stop, start);
    const far = model.legDefault + 1;

    // 승차: 평소 시각 그대로. 처음 가는 정류장은 가장 가까운 자리에 끼우고 그 앞 정류장들을 함께 당긴다
    const pickStops = [...new Set(loop.pick.map(r => r.pickup))];
    const pickTime = new Map();
    for (const stop of pickStops) if (usual(stop) !== null) pickTime.set(stop, start - usual(stop));
    const pickOrder = [...pickTime.keys()].sort((a, b) => pickTime.get(a) - pickTime.get(b) || (a < b ? -1 : 1));
    const fresh = pickStops.filter(stop => !pickTime.has(stop));
    for (const stop of fresh) {
      let at = 0;
      if (pickOrder.length) {
        let bestCost = Infinity;
        for (let i = 0; i <= pickOrder.length; i += 1) {
          const cost = (i ? leg(model, pickOrder[i - 1], stop, far) : 0) + (i < pickOrder.length ? leg(model, stop, pickOrder[i], far) : 0);
          if (cost <= bestCost) { bestCost = cost; at = i; }
        }
      }
      pickOrder.splice(at, 0, stop);
    }
    pickOrder.forEach((stop, i) => {
      if (!fresh.includes(stop)) return;
      const next = pickOrder[i + 1];
      if (next !== undefined && pickTime.has(next)) pickTime.set(stop, pickTime.get(next) - Math.max(1, leg(model, stop, next)));
      else if (i) pickTime.set(stop, pickTime.get(pickOrder[i - 1]) + Math.max(1, leg(model, pickOrder[i - 1], stop)));
      else pickTime.set(stop, start - 35);
    });
    for (let i = pickOrder.length - 2; i >= 0; i -= 1) {
      const [a, b] = [pickOrder[i], pickOrder[i + 1]];
      if (!fresh.includes(a) && !fresh.includes(b)) continue;
      const pull = pickTime.get(a) - (pickTime.get(b) - Math.max(1, leg(model, a, b)));
      if (pull > 0) for (const stop of pickOrder.slice(0, i + 1)) pickTime.set(stop, pickTime.get(stop) - pull);
    }
    if (fresh.length) flags.push(`처음 가는 정류장 ${fresh.length}곳 (순서 확인)`);

    // 하차: 승차와 한 줄로 섞는다 (가정)
    //   ① 승차도 하는 정류장이면 그때 같이 내린다
    //   ② 하차만 하는 정류장은 그 호차가 평소 그곳을 지나는 시각에 끼운다
    //   ③ 평소 시각을 모르는 정류장(또는 승차가 없는 바퀴)은 출발 직후부터 차례로 내린다
    const dropStops = [...new Set(loop.drop.map(r => r.dropoff))];
    const depart = base + DEPART_MINUTE;
    const dropTime = new Map();
    const early = [];
    let tight = 0;
    let eta = null;
    let routeKm = null;
    let routed = new Set();
    if (model.geo) {
      // 지도 핀이 있을 때: 하차만 하는 정류장을 동선에 끼워 시각을 정한다
      //   · 승차도 하는 정류장이면 그때 같이 내린다
      //   · 핀이 없는데 그 호차의 평소 시각을 아는 정류장은 그 시각을 쓴다
      //   · 나머지는 routeDrops 가 가장 덜 돌아가는 자리에 끼운다 (핀도 기록도 없으면 평균 이동 시간으로 어림)
      const located = model.geo.pos;
      const insert = [];
      for (const stop of dropStops) {
        if (pickTime.has(stop)) dropTime.set(stop, pickTime.get(stop));
        else if (!located.has(stop) && pickOrder.length && usual(stop) !== null && start - usual(stop) >= depart + ACADEMY_LEG_MINUTES) dropTime.set(stop, start - usual(stop));
        else insert.push(stop);
      }
      const anchorMap = new Map();
      for (const [stop, t] of [...pickTime, ...dropTime]) anchorMap.set(key(t, stop), [t, stop]);
      const anchors = [...anchorMap.values()].sort((a, b) => a[0] - b[0] || (a[1] < b[1] ? -1 : 1));
      const result = routeDrops(model, base, anchors, insert);
      for (const [stop, t] of result.times) dropTime.set(stop, t);
      routed = new Set(result.times.keys());
      ({ tight, eta } = result);
      routeKm = result.km;
      const unknown = insert.filter(stop => !located.has(stop)).length;
      if (tight) flags.push(`하차 ${insert.length}곳이 다음 승차 전에 ${tight}분 모자람 (시각을 줄여 넣음)`);
      if (unknown) flags.push(`위치를 모르는 하차 정류장 ${unknown}곳 (핀 확인 필요)`);
    } else {
      for (const stop of dropStops) {
        if (pickTime.has(stop)) dropTime.set(stop, pickTime.get(stop));
        else if (pickOrder.length && usual(stop) !== null && start - usual(stop) >= depart + ACADEMY_LEG_MINUTES) dropTime.set(stop, start - usual(stop));
        else early.push(stop);
      }
      early.sort((a, b) => {
        const [ua, ub] = [usual(a), usual(b)];
        if ((ua === null) !== (ub === null)) return ua === null ? 1 : -1;
        return (ub || 0) - (ua || 0) || (a < b ? -1 : 1);
      });
      let clock = depart;
      early.forEach((stop, i) => {
        clock += i ? Math.max(1, leg(model, early[i - 1], stop)) : ACADEMY_LEG_MINUTES;
        dropTime.set(stop, clock);
      });
      tight = 0;
      const later = [...pickTime, ...dropTime].filter(([stop]) => !early.includes(stop)).map(([, t]) => t);
      if (early.length && later.length && dropTime.get(early.at(-1)) > Math.min(...later) - 1) {
        const end = Math.min(...later) - 1;
        const lastEarly = dropTime.get(early.at(-1));
        tight = Math.ceil(lastEarly - end);
        const scale = Math.max(0, end - depart) / (lastEarly - depart);
        for (const stop of early) dropTime.set(stop, depart + (dropTime.get(stop) - depart) * scale);
        flags.push(`출발 직후 하차 ${early.length}곳이 ${tight}분 모자람 (시각을 줄여 넣음)`);
      }
    }

    const visitMap = new Map();
    for (const [stop, t] of [...pickTime, ...dropTime]) visitMap.set(key(t, stop), [t, stop]);
    const visits = [...visitMap.values()].sort((a, b) => a[0] - b[0] || (a[1] < b[1] ? -1 : 1));
    const order = new Map(visits.map(([, stop], i) => [stop, i + 1]));
    let late = 0;
    let limit = null;
    if (visits.length) {
      const [lastTime, lastStop] = visits.at(-1);
      const limitMinute = model.lastLimit.get(lastStop);
      if (limitMinute !== undefined) limit = base + limitMinute;
      if (routed.has(lastStop)) {
        // 동선 계산이 하차를 맨 끝에 놓은 바퀴: 핀 거리로 학원 도착을 어림해 본다
        if (eta > base + ARRIVE_BY_MINUTE + 0.5) {
          late = Math.ceil(eta - base - ARRIVE_BY_MINUTE);
          flags.push(`마지막 하차 뒤 학원 도착 예상 ${Math.ceil(eta - base)}분 → ${ARRIVE_BY_MINUTE}분 넘음 (핀 거리로 추정)`);
        }
      } else if (limit !== null && lastTime > limit) {
        late = Math.ceil(lastTime - limit);
        flags.push(`마지막 정류장이 평소 가장 늦던 시각(${limitMinute}분)보다 ${late}분 늦음 → ${ARRIVE_BY_MINUTE}분 도착 확인`);
      } else if (limit === null && lastTime - base >= 45) {
        flags.push(`마지막 정류장이 ${Math.floor(lastTime - base)}분 → ${ARRIVE_BY_MINUTE}분 도착 확인`);
      }
      if (visits[0][0] < depart) flags.push('첫 정류장이 출발 시각보다 빠름');
      if (eta === null && model.geo) { // 하차를 끼우지 않은 바퀴도 학원 도착 예상을 적어 둔다 (경고는 아님)
        const toAcademy = tripMinutes(model, lastStop, ACADEMY);
        eta = toAcademy === null ? null : lastTime + toAcademy;
      }
    }
    if (loop.vehicle === UNASSIGNED) flags.push('호차 미정');
    for (const r of loop.drop) Object.assign(riders.get(r.id), { dropoffTime: dropTime.get(r.dropoff), dropoffOrder: order.get(r.dropoff) });
    for (const r of loop.pick) Object.assign(riders.get(r.id), { pickupTime: pickTime.get(r.pickup), pickupOrder: order.get(r.pickup) });
    summary.push({
      hour: loop.hour, vehicle: loop.vehicle, drops: loop.drop.length, picks: loop.pick.length, stops: visits.length,
      first: visits.length ? visits[0][0] : null, last: visits.length ? visits.at(-1)[0] : null, limit, tight, late,
      fresh: fresh.length, together: dropStops.filter(stop => pickTime.has(stop)).length, eta, km: routeKm, flags,
    });
  }
  return { riders, loops: summary };
};

// ───────── 직원이 짠 값과 비교 ─────────

/**
 * 같은 날의 실제 기록(records)을 명단으로 삼아 초안을 만들고, 직원이 넣은 호차·시각과 비교한다.
 * 이름을 쓰지 않으며, 맞고 틀린 건수와 오차만 돌려준다.
 */
export const compareDay = (model, records) => {
  const roster = records.map((r, id) => ({ id, start: r.start, pickup: r.pickupTime !== null ? r.pickup : null, dropoff: r.dropoff }));
  const { riders, loops } = planDay(model, roster);
  const result = { pickups: 0, pickupVehicleMatch: 0, pickupUnassigned: 0, dropoffs: 0, dropoffVehicleMatch: 0, timeErrors: [], rows: [], loops };
  records.forEach((r, id) => {
    const plan = riders.get(id);
    if (roster[id].pickup) {
      result.pickups += 1;
      result.pickupVehicleMatch += plan.pickupVehicle === r.pickupVehicle ? 1 : 0;
      result.pickupUnassigned += plan.pickupVehicle === UNASSIGNED ? 1 : 0;
      result.timeErrors.push(Math.abs(plan.pickupTime - r.pickupTime));
    }
    if (r.dropoff) {
      result.dropoffs += 1;
      result.dropoffVehicleMatch += plan.dropoffVehicle === r.dropoffVehicle ? 1 : 0;
    }
    result.rows.push({ record: r, plan });
  });
  return result;
};
