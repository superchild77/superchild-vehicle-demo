// "확실한 것만 자동 저장" (테스트 단계). 무엇을 저장할지 계획만 세운다. 저장 자체는 App 의 commitDispatch(기존 배차 저장 경로)가 한다.
//
// 데스크가 신규 요청을 올린 직후, 아래를 모두 만족할 때만 사람 손 없이 시간표에 넣는다. 하나라도 아니면 요청은 지금처럼 대기 중으로 남는다.
//   · 신규 요청이고 (변경·보강 아님), 방특 지점이 아니고, 그 원생의 같은 요일·수업 줄이 시간표에 없다
//   · 타는 곳: 그 요일·그 수업에 이미 태우는 정류장이고, 그 줄들의 호차가 모두 같다 (시각은 그 줄들의 시각)
//   · 내리는 곳: 그 요일·그 수업에 이미 내려 주는(또는 태우는) 정류장이고, 그 줄들의 호차가 모두 같다
// 새로 만드는 시간표 줄의 모양은 배차 관리 화면(DispatchPage 의 doD)이 신규 요청에 만드는 줄과 같아야 한다.
import { suggestDispatch } from './dispatchSuggestion.js';

const isMakeupRequest = request => request?.type === '보강' || request?.isBogang === true;

export const AUTO_SAVE_BRANCHES = Object.freeze(['가경동']);

/** 연습용 데이터베이스이거나 VITE_AUTO_DISPATCH_AUTOSAVE=1 로 켠 경우에만, 정해 둔 지점에서 동작한다. */
export const isAutoSaveEnabled = ({ practice = false, flag = '', branch = '' } = {}) =>
  (practice === true || flag === '1') && AUTO_SAVE_BRANCHES.includes(branch);

const splitRide = value => {
  const text = String(value || '');
  if (text.startsWith('승차만/')) return { pickup: text.slice(4), dropoff: '' };
  if (text.startsWith('하차만/')) return { pickup: '', dropoff: text.slice(4) };
  const at = text.indexOf('/하차.');
  if (at >= 0) return { pickup: text.slice(0, at), dropoff: text.slice(at + 4) };
  return { pickup: text, dropoff: text };
};

/**
 * 신규 요청 + 입력값(form) → 시간표에 더할 줄과 요청 갱신값. DispatchPage doD 의 신규 요청 네 갈래와 같은 모양이다.
 * form: { pickupVehicle, dropoffVehicle, sameVehicle, time }   timestamp: 숫자(ms)
 */
export const buildNewDispatch = ({ request, form, timestamp }) => {
  const stored = splitRide(request.location);
  const field = splitRide(request.pickupLocation);
  const pickupLoc = field.pickup || stored.pickup || '';
  const dropoffLoc = request.dropoffLocation || field.dropoff || stored.dropoff || '';
  const serviceType = request.serviceType || 'round';
  const hachaOnly = form.time === '하차만' || serviceType === 'dropoff_only';
  const pickupOnly = serviceType === 'pickup_only' && !hachaOnly;
  const dropVehicle = form.sameVehicle ? form.pickupVehicle : form.dropoffVehicle;
  const common = { slot: request.slot, name: request.name, phone: request.phone, startDate: request.startDate || '', routeGroupId: request.routeGroupId || request.id, requestId: request.id };
  const processedAt = new Date(timestamp).toISOString();
  const done = (vehicle, time) => ({ status: '배차완료', vehicle, time, processedAt });
  const id = `s-${timestamp}`;
  if (hachaOnly) {
    const place = dropoffLoc || pickupLoc;
    return {
      requestUpdate: done(form.pickupVehicle, '하차만'),
      entries: [{ day: request.day, entry: { id, ...common, vehicle: form.pickupVehicle, time: '하차만', location: place ? `하차만/${place}` : '하차만', note: request.note, ridePart: 'dropoff' } }],
    };
  }
  if (pickupOnly) {
    return {
      requestUpdate: done(form.pickupVehicle, form.time),
      entries: [{ day: request.day, entry: { id, ...common, vehicle: form.pickupVehicle, time: form.time, location: pickupLoc ? `승차만/${pickupLoc}` : '승차만', note: request.note, ridePart: 'pickup' } }],
    };
  }
  if (dropVehicle === form.pickupVehicle) {
    const location = dropoffLoc && dropoffLoc !== pickupLoc ? `${pickupLoc}/하차.${dropoffLoc}` : pickupLoc;
    return {
      requestUpdate: done(form.pickupVehicle, form.time),
      entries: [{ day: request.day, entry: { id, ...common, vehicle: form.pickupVehicle, time: form.time, location, note: request.note, ridePart: 'round' } }],
    };
  }
  const pairId = `pair-${timestamp}`;
  const note = request.note || '';
  return {
    requestUpdate: done(`${form.pickupVehicle}(승차)/${dropVehicle}(하차)`, form.time),
    entries: [
      { day: request.day, entry: { id: `${id}-p`, ...common, vehicle: form.pickupVehicle, time: form.time, location: `승차만/${pickupLoc}`, note: `${note}${note ? ' / ' : ''}하차:${dropVehicle}`, ridePart: 'pickup', pairId } },
      { day: request.day, entry: { id: `${id}-d`, ...common, vehicle: dropVehicle, time: '하차만', location: `하차만/${dropoffLoc || pickupLoc}`, note: `승차:${form.pickupVehicle} ${form.time}`, ridePart: 'dropoff', pairId } },
    ],
  };
};

const sure = part => Boolean(part && part.vehicle && part.basis === 'day' && part.count === part.total);

/**
 * 자동으로 저장해도 되는 요청이면 저장 계획을, 아니면 { skip: 이유 } 를 돌려준다.
 * → { operations, requestUpdate, audit, form, summary } | { skip }
 */
export const planAutoDispatch = ({ request, schedule, days, today = '', specialMode = false, timestamp = Date.now() }) => {
  if (!request || request.status !== '대기중') return { skip: '대기 중 요청이 아님' };
  if (request.type !== '신규' || isMakeupRequest(request)) return { skip: '신규 요청이 아님 (변경·보강은 사람이 처리)' };
  if (specialMode) return { skip: '방특 지점' };
  if (!days.includes(request.day)) return { skip: '요일을 알 수 없음' };
  const sameChild = (schedule?.[request.day] || []).some(entry => entry && entry.slot === request.slot && String(entry.name || '').trim() === String(request.name || '').trim());
  if (sameChild) return { skip: '같은 이름의 줄이 그 요일·수업에 이미 있음' };
  if (days.some(day => (schedule?.[day] || []).some(entry => entry && String(entry.requestId || '') === String(request.id)))) return { skip: '이 요청으로 만든 줄이 이미 있음' };

  const suggestion = suggestDispatch({ schedule, days, request, today });
  const { pickup, dropoff, form } = suggestion;
  if (!form) return { skip: '추천 없음' };
  if (pickup && !(sure(pickup) && pickup.timeBasis === 'same' && pickup.time)) return { skip: '타는 곳 근거가 약함' };
  if (dropoff && !sure(dropoff)) return { skip: '내리는 곳 근거가 약함' };
  if (!pickup && !dropoff) return { skip: '장소를 읽지 못함' };

  const built = buildNewDispatch({ request, form, timestamp });
  const summary = form.time === '하차만'
    ? `${form.pickupVehicle} 하차만`
    : `${form.pickupVehicle} ${form.time}${form.sameVehicle ? '' : ` · 하차 ${form.dropoffVehicle}`}`;
  return {
    form, summary,
    operations: built.entries.map(({ day, entry }) => ({ type: 'add', day, entry })),
    requestUpdate: built.requestUpdate,
    audit: {
      action: '자동 배차완료', category: 'dispatch',
      target: { name: request.name, day: request.day, slot: request.slot, vehicle: form.pickupVehicle },
      before: { status: '대기중' },
      after: { status: '배차완료', vehicle: built.requestUpdate.vehicle, time: built.requestUpdate.time, basis: '같은 요일·같은 수업에 이미 태우는 정류장' },
      undoPayload: {
        type: 'dispatch_undo', reqId: request.id, reqBefore: { status: '대기중', vehicle: '', time: '', processedAt: '' },
        addedEntryIds: built.entries.map(({ day, entry }) => ({ day, id: entry.id })), scheduleBefores: [],
      },
    },
  };
};
