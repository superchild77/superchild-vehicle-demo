// 배차 관리 화면의 "자동 추천" (테스트 단계). 계산만 한다. 저장하거나 문자를 보내지 않는다.
//
// 대기 중인 요청 하나에 대해, 지금 시간표에 있는 다른 원생의 배차를 보고
//   · 승차 호차와 탑승 시각 = 그 정류장을 이미 태우는 호차와 시각
//   · 하차 호차 = 그 정류장에 이미 내려 주는 호차
// 를 추천한다. 가까운 근거부터 쓴다: 같은 요일·같은 수업 → 다른 요일 같은 수업 → 다른 수업 시간.
// 그 요일·수업에 처음 가는 정류장의 시각은, 다른 날 그 정류장의 앞뒤 정류장과 벌어진 분을 그 요일 동선에 옮겨서 정한다.
// 시간표에 없는 정류장은 추천하지 않는다. 이름·전화번호는 읽지 않는다.
// 정류장 이름 읽기는 autoDispatch.js 와 같은 규칙(canonStop, toRecord)을 쓴다.
import { canonStop, classStart, formatTime, toRecord } from './autoDispatch.js';

/** 추천을 켜는 지점. 정류장 이름 정리표가 가경점 기준이라 가경점만 연다. */
export const SUGGESTION_BRANCHES = Object.freeze(['가경동']);

/** 연습용 데이터베이스이거나 VITE_AUTO_DISPATCH_SUGGEST=1 로 켠 경우에만, 정해 둔 지점에서 보인다. */
export const isSuggestionEnabled = ({ practice = false, flag = '', branch = '' } = {}) =>
  (practice === true || flag === '1') && SUGGESTION_BRANCHES.includes(branch);

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const isPast = (value, today) => ISO_DATE.test(String(value || '')) && ISO_DATE.test(String(today || '')) && value < today;

const median = values => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

/** 가장 많이 나온 호차 (같으면 번호가 작은 쪽) + 호차별 횟수 */
const tally = (rows, field) => {
  const counts = new Map();
  for (const row of rows) counts.set(row[field], (counts.get(row[field]) || 0) + 1);
  let best = null;
  for (const vehicle of [...counts.keys()].sort()) if (best === null || counts.get(vehicle) > counts.get(best)) best = vehicle;
  return { vehicle: best, counts };
};

/** 요청의 장소 칸 → 승차·하차 장소 원문. 배차 화면(DispatchPage)이 장소를 나누는 방식과 같다. */
const splitRide = value => {
  const text = String(value || '');
  if (text.startsWith('승차만/')) return { pickup: text.slice(4), dropoff: '' };
  if (text.startsWith('하차만/')) return { pickup: '', dropoff: text.slice(4) };
  const at = text.indexOf('/하차.');
  if (at >= 0) return { pickup: text.slice(0, at), dropoff: text.slice(at + 4) };
  return { pickup: text, dropoff: text };
};

/** 요청 → { start, dropOnly, pickupOnly, pickup: [정류장, 세부 위치], dropoff: [...] } */
export const readRequest = request => {
  const stored = splitRide(request?.location);
  const field = splitRide(request?.pickupLocation);
  const serviceType = request?.serviceType || 'round';
  const dropOnly = serviceType === 'dropoff_only' || request?.time === '하차만';
  const pickupOnly = serviceType === 'pickup_only' && !dropOnly;
  const pickupRaw = field.pickup || stored.pickup || '';
  const dropoffRaw = request?.dropoffLocation || field.dropoff || stored.dropoff || '';
  return {
    start: classStart(request?.slot), dropOnly, pickupOnly,
    pickup: dropOnly ? [null, null] : canonStop(pickupRaw),
    dropoff: pickupOnly ? [null, null] : canonStop(dropoffRaw || pickupRaw),
  };
};

/**
 * 시간표 → 계산용 기록. 끝난 항목(종료일·보강일이 지난 것)과 exclude 로 준 항목은 뺀다.
 * exclude: [{ day, id }] (변경 요청의 원래 항목처럼 근거에서 빼야 하는 줄)
 */
export const scheduleRecords = ({ schedule, days, today = '', exclude = [] }) => {
  const skip = new Set(exclude.map(x => `${x.day}::${x.id}`));
  const rows = [];
  for (const day of days) {
    for (const entry of schedule?.[day] || []) {
      if (!entry || skip.has(`${day}::${entry.id}`)) continue;
      if (isPast(entry.endDate, today) || isPast(entry.expireDate, today)) continue;
      const record = toRecord(entry, day);
      if (!record) continue;
      const vehicleOk = value => /^\d호$/.test(value || '');
      rows.push({
        day, id: entry.id, start: record.start,
        pickup: record.hasPickup && record.pickupTime !== null && vehicleOk(record.pickupVehicle) ? record.pickup : null,
        pickupGate: record.pickupGate, pickupTime: record.pickupTime, pickupVehicle: record.pickupVehicle,
        dropoff: record.hasDropoff && vehicleOk(record.dropoffVehicle) ? record.dropoff : null,
        dropoffVehicle: record.dropoffVehicle,
      });
    }
  }
  return rows;
};

/** 가까운 근거부터: 같은 요일·같은 수업('day') → 다른 요일 같은 수업('class') → 다른 수업 시간('stop') */
const firstTier = (rows, day, start) => {
  const tiers = [
    ['day', rows.filter(r => r.day === day && r.start === start)],
    ['class', rows.filter(r => r.start === start)],
    ['stop', rows],
  ];
  return tiers.find(([, found]) => found.length) || ['none', []];
};

export const NEIGHBOR_MAX_GAP = 10; // 앞뒤 정류장으로 볼 수 있는 간격(분). 이보다 멀면 평소 시각을 쓴다
export const MIN_PULL = 3; // 끼울 자리가 이만큼(분) 이상 모자랄 때만 앞 정류장을 당기는 안을 낸다
export const NEIGHBOR_SLACK = 3; // 가장 가까운 이웃보다 이만큼 더 먼 이웃까지 함께 본다

/** 한 바퀴(요일·수업·호차)마다 정류장 → 태우는 시각(분) */
const pickupRuns = rows => {
  const runs = new Map();
  for (const r of rows) {
    if (!r.pickup) continue;
    const runKey = `${r.day}|${r.start}|${r.pickupVehicle}`;
    if (!runs.has(runKey)) runs.set(runKey, new Map());
    const stops = runs.get(runKey);
    if (!stops.has(r.pickup)) stops.set(r.pickup, []);
    stops.get(r.pickup).push(r.pickupTime);
  }
  for (const stops of runs.values()) for (const [stop, times] of stops) stops.set(stop, median(times));
  return runs;
};

/**
 * 그 요일·수업·호차 동선에 정류장을 끼울 때의 시각(분). 다른 바퀴에서 그 정류장과 가까이(10분 이내) 붙어 있던 정류장이
 * 오늘 동선에도 있으면, 오늘 그 정류장 시각에 그때 벌어진 분을 더한다. 맞춰 볼 이웃이 없으면 null.
 */
const neighborTime = (rows, { day, start }, vehicle, stop) => {
  const runs = pickupRuns(rows);
  const today = runs.get(`${day}|${start}|${vehicle}`);
  if (!today || !today.size) return null;
  const estimates = [];
  for (const stops of runs.values()) {
    if (!stops.has(stop)) continue;
    const at = stops.get(stop);
    for (const [other, time] of stops) if (other !== stop && today.has(other)) estimates.push([Math.abs(at - time), today.get(other) + (at - time)]);
  }
  if (!estimates.length) return null;
  const nearest = Math.min(...estimates.map(([gap]) => gap));
  if (nearest > NEIGHBOR_MAX_GAP) return null;
  const minutes = Math.round(median(estimates.filter(([gap]) => gap <= nearest + NEIGHBOR_SLACK).map(([, value]) => value)));
  return start - minutes > 0 && start - minutes <= 90 ? minutes : null;
};

/**
 * 그 요일·수업·호차 동선에 새 정류장을 끼울 자리가 모자라면, 앞 정류장들을 당기는 안을 만든다 (시각 재설정안).
 *   앞 정류장 P, 뒤 정류장 N 사이에 끼울 때: 다른 바퀴에서 본 P→새 정류장, 새 정류장→N 의 가장 짧았던 간격의 합이 지금 P~N 간격보다 크면
 *   모자란 분만큼 P 와 그 앞 정류장을 모두 당기고, 새 정류장은 N 에서 거꾸로 센 시각에 둔다 (N 과 그 뒤, 학원 도착은 그대로).
 * → { minutes(새 정류장 시각), pull(당기는 분), stops(당길 정류장 이름들), last(맨 끝 정류장이 되는지) }
 */
const insertionPlan = (rows, { day, start }, vehicle, stop, fitted) => {
  const runs = pickupRuns(rows);
  const today = runs.get(`${day}|${start}|${vehicle}`);
  const none = { minutes: fitted, pull: 0, stops: [], last: false };
  if (!today || !today.size) return none;
  const ordered = [...today].sort((a, b) => a[1] - b[1]);
  const before = ordered.filter(([, time]) => time <= fitted);
  const after = ordered.filter(([, time]) => time > fitted);
  if (!after.length) return { ...none, last: true };
  if (!before.length) return none;
  const [prev, prevTime] = before.at(-1);
  const [next, nextTime] = after[0];
  const seen = (from, to) => { // 다른 바퀴에서 from 다음에 to 가 가장 짧게는 몇 분 뒤였는지 (가까이 붙어 있던 경우만)
    const gaps = [];
    for (const stops of runs.values()) {
      if (!stops.has(from) || !stops.has(to)) continue;
      const gap = stops.get(to) - stops.get(from);
      if (gap > 0 && gap <= NEIGHBOR_MAX_GAP) gaps.push(gap);
    }
    return gaps.length ? Math.min(...gaps) : null;
  };
  const [toStop, fromStop] = [seen(prev, stop), seen(stop, next)];
  if (toStop === null || fromStop === null) return none;
  const pull = Math.round(toStop + fromStop - (nextTime - prevTime));
  if (pull < MIN_PULL) return none;
  return { minutes: Math.round(nextTime - fromStop), pull, stops: before.map(([name]) => name), last: false };
};

/**
 * 정류장 하나가 비게 될 때(퇴원), 앞 정류장들을 늦추는 안을 만든다 (끼워 넣을 때의 반대쪽).
 *   rows 는 빠지는 원생의 줄을 이미 뺀 기록이다. 그 요일·수업·호차 동선에 그 정류장이 아직 남아 있으면(다른 원생이 탐) 안을 내지 않는다.
 *   빠지는 정류장의 앞 정류장 P 와 뒤 정류장 N 을 다른 바퀴에서 "사이에 다른 정류장 없이" 이어 간 간격 중 가장 길었던 값을
 *   P→N 직행 시간으로 보고, 지금 P~N 간격이 그보다 MIN_PULL 분 이상 크면 P 와 그 앞 정류장을 그 차이만큼 늦춘다
 *   (N 과 그 뒤, 학원 도착은 그대로). 늦추는 쪽은 학원 도착이 늦어질 수 있어, 당길 때(가장 짧은 간격)보다 조심스럽게 잡는다.
 * → { delay(늦추는 분, 0 이면 안 없음), stops(늦출 정류장 이름들), reason: 'ok'|'shared'|'first'|'last'|'unknown'|'small'|'empty' }
 */
export const removalPlan = (rows, { day, start }, vehicle, stop, time) => {
  const runs = pickupRuns(rows);
  const key = `${day}|${start}|${vehicle}`;
  const today = runs.get(key);
  const none = reason => ({ delay: 0, stops: [], reason });
  if (!today || !today.size) return none('empty');
  if (today.has(stop)) return none('shared');
  const ordered = [...today].sort((a, b) => a[1] - b[1]);
  const before = ordered.filter(([, at]) => at <= time);
  const after = ordered.filter(([, at]) => at > time);
  if (!after.length) return none('last');
  if (!before.length) return none('first');
  const [prev, prevTime] = before.at(-1);
  const [next, nextTime] = after[0];
  const gaps = [];
  for (const [runKey, stops] of runs) {
    if (runKey === key || !stops.has(prev) || !stops.has(next)) continue;
    const [from, to] = [stops.get(prev), stops.get(next)];
    if (to - from <= 0 || to - from > NEIGHBOR_MAX_GAP) continue;
    if ([...stops].some(([name, at]) => name !== prev && name !== next && at > from && at < to)) continue; // 사이에 들르는 곳이 있으면 직행이 아니다
    gaps.push(to - from);
  }
  if (!gaps.length) return none('unknown');
  const delay = Math.round(nextTime - prevTime - Math.max(...gaps));
  if (delay < MIN_PULL) return none('small');
  return { delay, stops: before.map(([name]) => name), reason: 'ok' };
};

const countsText = counts => [...counts].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([v, n]) => `${v} ${n}명`).join(', ');

/**
 * 기록(rows)과 찾는 정류장으로 추천을 만든다.
 * target: { day, start, pickup: [정류장, 세부 위치], dropoff: [정류장, 세부 위치], dropOnly, pickupOnly }
 * → { pickup, dropoff, form, shiftForm, notes }
 *   pickup:  null(승차 없음) | { stop, gate, vehicle, time, timeBasis, shift, basis, count, total, others }
 *            timeBasis: 'same'(그 요일·수업에 이미 태우는 시각) | 'neighbor'(앞뒤 정류장에 맞춤) | 'usual'(다른 날 평소 시각) | ''
 *            shift: 끼울 자리가 모자랄 수 있을 때의 시각 재설정안 { time(새 원생 시각), pull(당기는 분), rows: [{ day, id, stop, from, to }] } 또는 null
 *   shiftForm: 시각 재설정안까지 넣을 때의 입력값 (form + timeEdits: { '요일::항목 id': 새 시각 }) 또는 null. 기본 form 은 다른 원생 시각을 건드리지 않는다.
 *   dropoff: null(하차 없음) | { stop, vehicle, basis, count, total, others, from: 'dropoff' | 'pickup' }
 *   form:    화면 입력칸에 넣을 값 { pickupVehicle, dropoffVehicle, sameVehicle, time } 또는 null(추천할 수 없음)
 *   basis:   'day' | 'class' | 'stop' | 'none'
 */
export const suggestFromRows = (rows, target) => {
  const notes = [];
  let pickup = null;
  const [pickupStop, pickupGate] = target.pickup || [null, null];
  if (pickupStop) {
    const [basis, found] = firstTier(rows.filter(r => r.pickup === pickupStop), target.day, target.start);
    const { vehicle, counts } = tally(found, 'pickupVehicle');
    let time = '';
    let timeBasis = '';
    let shift = null;
    let last = false;
    if (vehicle) {
      const sameVehicle = found.filter(r => r.pickupVehicle === vehicle);
      const sameGate = pickupGate ? sameVehicle.filter(r => r.pickupGate === pickupGate) : [];
      const offsets = (sameGate.length ? sameGate : sameVehicle).map(r => r.start - r.pickupTime).filter(m => m > 0 && m <= 90);
      const fitted = basis === 'day' ? null : neighborTime(rows, target, vehicle, pickupStop);
      if (fitted !== null) {
        const plan = insertionPlan(rows, target, vehicle, pickupStop, fitted);
        time = formatTime(fitted);
        timeBasis = 'neighbor';
        last = plan.last;
        if (plan.pull) {
          const moved = new Set(plan.stops);
          const moving = rows.filter(r => r.day === target.day && r.start === target.start && r.pickupVehicle === vehicle && r.pickup && moved.has(r.pickup))
            .sort((a, b) => a.pickupTime - b.pickupTime || (a.id < b.id ? -1 : 1))
            .map(r => ({ day: r.day, id: r.id, stop: r.pickup, from: formatTime(r.pickupTime), to: formatTime(r.pickupTime - plan.pull) }));
          // 시(時)가 바뀌는 줄이 있으면 안을 내지 않는다 (배차 화면의 시각 고치기 칸은 분만 바꾸는 칸이다)
          const sameHour = moving.every(x => x.from.split(':')[0] === x.to.split(':')[0]);
          if (moving.length && sameHour) shift = { time: formatTime(plan.minutes), pull: plan.pull, rows: moving };
        }
      }
      else if (offsets.length) { time = formatTime(target.start - Math.round(median(offsets))); timeBasis = basis === 'day' ? 'same' : 'usual'; }
    }
    pickup = { stop: pickupStop, gate: pickupGate || '', vehicle, time, timeBasis, shift, basis, count: vehicle ? counts.get(vehicle) : 0, total: found.length, others: counts.size > 1 ? countsText(counts) : '' };
    if (basis === 'none') notes.push('승차 정류장이 지금 시간표에 없습니다 (처음 가는 정류장). 추천하지 못합니다.');
    else if (basis !== 'day') {
      notes.push(timeBasis === 'neighbor'
        ? '이 요일·수업에는 이 승차 정류장이 처음입니다. 시각은 이 호차의 앞뒤 정류장에 맞춰 넣었습니다. 순서를 확인해 주세요.'
        : '이 요일·수업에는 이 승차 정류장이 처음입니다. 시각은 다른 날 평소 시각이라 이 요일 동선과 안 맞을 수 있습니다.');
      if (shift) notes.push(`끼울 자리가 ${shift.pull}분 모자랄 수 있습니다. 앞 정류장 원생 ${shift.rows.length}명을 ${shift.pull}분 당기는 안을 아래에 적었습니다.`);
      if (last) notes.push('이 호차의 맨 끝 정류장이 됩니다. 학원 도착 시각을 확인해 주세요.');
    }
  } else if (!target.dropOnly) notes.push('승차 장소를 정류장 이름으로 읽지 못했습니다.');

  let dropoff = null;
  const [dropoffStop] = target.dropoff || [null, null];
  if (dropoffStop) {
    let from = 'dropoff';
    let field = 'dropoffVehicle';
    let [basis, found] = firstTier(rows.filter(r => r.dropoff === dropoffStop), target.day, target.start);
    if (basis === 'none') { // 내려 준 기록이 없으면 그 정류장을 태우는 호차로 본다 (전체 초안 계산과 같은 순서)
      [basis, found] = firstTier(rows.filter(r => r.pickup === dropoffStop), target.day, target.start);
      field = 'pickupVehicle';
      from = 'pickup';
    }
    const { vehicle, counts } = tally(found, field);
    dropoff = { stop: dropoffStop, vehicle, basis, count: vehicle ? counts.get(vehicle) : 0, total: found.length, others: counts.size > 1 ? countsText(counts) : '', from };
    if (basis === 'none') notes.push('하차 정류장이 지금 시간표에 없습니다. 하차 호차는 추천하지 못합니다.');
  } else if (!target.pickupOnly) notes.push('하차 장소를 정류장 이름으로 읽지 못했습니다.');

  let form = null;
  let shiftForm = null;
  if (target.dropOnly) {
    if (dropoff?.vehicle) form = { pickupVehicle: dropoff.vehicle, dropoffVehicle: dropoff.vehicle, sameVehicle: true, time: '하차만' };
  } else if (pickup?.vehicle && pickup.time) {
    const dropVehicle = !target.pickupOnly && dropoff?.vehicle ? dropoff.vehicle : pickup.vehicle;
    form = { pickupVehicle: pickup.vehicle, dropoffVehicle: dropVehicle, sameVehicle: dropVehicle === pickup.vehicle, time: pickup.time };
    // 시각 재설정안: 배차 화면의 "같은 시간대 원생" 시각 고치기 칸에 넣을 값. 사람이 따로 골라야 들어가고, 저장은 배차 완료를 눌러야 된다
    if (pickup.shift) shiftForm = { ...form, time: pickup.shift.time, timeEdits: Object.fromEntries(pickup.shift.rows.map(x => [`${x.day}::${x.id}`, x.to])) };
  }
  return { pickup, dropoff, form, shiftForm, notes };
};

/** 대기 중인 요청 하나의 추천. 변경 요청이면 그 원생의 원래 항목은 근거에서 뺀다. */
export const suggestDispatch = ({ schedule, days, request, today = '' }) => {
  const read = readRequest(request);
  if (read.start === null) return { pickup: null, dropoff: null, form: null, shiftForm: null, notes: ['수업 시간을 읽을 수 없어 추천하지 못합니다.'] };
  const exclude = request?.origEntryId && request?.origDay ? [{ day: request.origDay, id: request.origEntryId }] : [];
  const rows = scheduleRecords({ schedule, days, today, exclude });
  return suggestFromRows(rows, { day: request.day, ...read });
};

const BASIS_TEXT = { day: '같은 요일·같은 수업', class: '다른 요일 같은 수업', stop: '다른 수업 시간' };

/** 추천 한쪽(승차 또는 하차)을 한 줄 설명으로. 근거가 없으면 빈 글자. */
export const basisText = part => {
  if (!part || !part.vehicle) return '';
  const who = part.time !== undefined || part.from === 'pickup' ? '태우는' : '내려 주는';
  const others = part.others ? ` · 호차별 ${part.others}` : '';
  return `${BASIS_TEXT[part.basis]} 시간표에서 이 정류장을 ${who} 원생 ${part.total}명 기준${others}`;
};
