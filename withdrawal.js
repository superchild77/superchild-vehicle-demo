// 차량 요청 화면의 "퇴원" (테스트 단계, 기본 꺼짐). 계산만 한다. 저장하거나 문자를 보내지 않는다.
//
// 흐름
//   1) 데스크가 원생과 마지막 탑승일을 올린다 → 요청(type '퇴원', 대기중)이 생긴다.
//   2) 올리자마자 그 원생 줄에 종료일(endDate)을 넣는다 (planWithdrawalApply). 종료일이 지나면 앱이 원래 하던 대로 줄이 빠진다.
//   3) 배차 관리 화면의 "퇴원 확인"에서 차량 선생님이 본다. 그 정류장이 비어 앞 정류장을 늦출 수 있으면 안을 보여 주고,
//      선생님이 고른 것만 시각을 바꾼다 (planWithdrawalConfirm). 등록이 잘못됐으면 취소한다 (planWithdrawalCancel).
// 새로 쓰는 값: 요청의 type '퇴원', withdrawRows(대상 줄), withdrawAppliedAt(종료일을 넣은 때). 시간표 줄에는 기존 endDate 만 쓴다.
import { toRecord, formatTime } from './autoDispatch.js';
import { getRetirementOperation } from './dispatchCompletion.js';
import { removalPlan, scheduleRecords } from './dispatchSuggestion.js';

export const WITHDRAWAL_TYPE = '퇴원';
export const WITHDRAWAL_BRANCHES = Object.freeze(['가경동']);

/** 연습용 데이터베이스이거나 VITE_AUTO_DISPATCH_WITHDRAWAL=1 로 켠 경우에만, 정해 둔 지점에서 보인다. */
export const isWithdrawalEnabled = ({ practice = false, flag = '', branch = '' } = {}) =>
  (practice === true || flag === '1') && WITHDRAWAL_BRANCHES.includes(branch);

export const isWithdrawalRequest = request => request?.type === WITHDRAWAL_TYPE;

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const isDate = value => ISO_DATE.test(String(value || ''));
const digits = value => String(value || '').replace(/\D/g, '');
const trimmed = value => String(value || '').trim();
const findEntry = (schedule, day, id) => (schedule?.[day] || []).find(entry => entry && String(entry.id) === String(id)) || null;
const isOneOff = entry => entry?.isBogang === true || Boolean(entry?.expireDate);

/** 같은 이름·같은 연락처의 줄을 모든 요일에서 찾는다. 이미 끝난 줄과 하루짜리 보강 줄은 뺀다. → [{ day, entry }] */
export const childRows = ({ schedule, days, name, phone, today = '' }) => {
  const rows = [];
  if (!trimmed(name)) return rows;
  for (const day of days) {
    for (const entry of schedule?.[day] || []) {
      if (!entry || isOneOff(entry)) continue;
      if (trimmed(entry.name) !== trimmed(name) || digits(entry.phone) !== digits(phone)) continue;
      if (isDate(entry.endDate) && isDate(today) && entry.endDate < today) continue;
      rows.push({ day, entry });
    }
  }
  return rows;
};

/** 퇴원 요청 한 건을 만든다 (원생 한 명, 줄 여러 개). 값이 모자라면 null. */
export const buildWithdrawalRequest = ({ rows, endDate, reason = '', id, createdAt }) => {
  if (!Array.isArray(rows) || !rows.length || !isDate(endDate) || !id) return null;
  const first = rows[0];
  const name = trimmed(first.entry.name);
  if (rows.some(({ entry }) => trimmed(entry.name) !== name)) return null;
  return {
    id, type: WITHDRAWAL_TYPE, name, phone: first.entry.phone || '',
    pickupLocation: first.entry.location || '', dropoffLocation: '', location: first.entry.location || '',
    slot: first.entry.slot || '', day: first.day,
    note: `[퇴원] 마지막 탑승 ${endDate} · ${rows.length}줄${trimmed(reason) ? ` | 사유: ${trimmed(reason)}` : ''}`,
    status: '대기중', vehicle: '', time: '', serviceType: 'round', startDate: '', endDate,
    withdrawRows: rows.map(({ day, entry }) => ({
      day, id: entry.id, slot: entry.slot || '', vehicle: entry.vehicle || '', time: entry.time || '', location: entry.location || '', prevEndDate: entry.endDate || '',
    })),
    createdAt,
  };
};

// 대상 줄의 지금 상태: 'gone'(시간표에 없음) | 'applied'(종료일이 이미 그 날짜이거나 더 이름) | 'pending'(아직 안 넣음) | 'other'(같은 번호의 줄이 다른 원생 것)
const rowState = (request, schedule, row) => {
  const entry = findEntry(schedule, row.day, row.id);
  if (!entry) return { state: 'gone', entry: null };
  if (trimmed(entry.name) !== trimmed(request.name)) return { state: 'other', entry };
  if (isDate(entry.endDate) && entry.endDate <= request.endDate) return { state: 'applied', entry };
  return { state: 'pending', entry };
};

// 아직 종료일이 안 들어간 줄에 종료일을 넣는 작업. 마지막 탑승일이 이미 지났으면 앱의 기존 규칙대로 줄을 뺀다.
const endOperations = (request, schedule, today) => {
  const operations = [];
  const befores = [];
  for (const row of request.withdrawRows || []) {
    const { state, entry } = rowState(request, schedule, row);
    if (state !== 'pending') continue;
    operations.push(getRetirementOperation({ day: row.day, id: entry.id, endDate: request.endDate, today }));
    befores.push({ day: row.day, entry: { ...entry } });
  }
  return { operations, befores };
};

const target = request => ({ name: request.name, day: request.day, slot: request.slot });
const usable = request => isWithdrawalRequest(request) && request.status === '대기중' && isDate(request.endDate) && Array.isArray(request.withdrawRows);

/**
 * 올리자마자 하는 일: 대상 줄에 종료일을 넣는다. 요청은 대기중으로 남는다(선생님 확인용).
 * → { operations, requestUpdate, audit, summary } | { skip }
 */
export const planWithdrawalApply = ({ request, schedule, today = '', timestamp = new Date().toISOString() }) => {
  if (!usable(request)) return { skip: '대기 중인 퇴원 요청이 아님' };
  if (request.withdrawAppliedAt) return { skip: '이미 종료일을 넣음' };
  const { operations, befores } = endOperations(request, schedule, today);
  if (!operations.length) return { skip: '종료일을 넣을 줄이 없음' };
  return {
    operations,
    requestUpdate: { withdrawAppliedAt: timestamp },
    summary: `마지막 탑승 ${request.endDate} · ${operations.length}줄`,
    audit: {
      action: '퇴원 등록', category: 'dispatch', target: target(request),
      before: { endDate: '' }, after: { endDate: request.endDate, rows: operations.length },
      // 되돌리면 줄은 등록 전으로, 요청은 삭제됨으로 돌아간다
      undoPayload: { type: 'dispatch_undo', reqId: request.id, reqBefore: { status: '삭제됨', withdrawAppliedAt: '', processedAt: timestamp }, addedEntryIds: [], scheduleBefores: befores },
    },
  };
};

const reasonText = {
  shared: '같은 정류장에 다른 원생이 있어 동선은 그대로입니다.',
  first: '맨 앞 정류장이라 다른 원생 시각은 그대로입니다.',
  last: '맨 끝 정류장입니다. 학원까지 걸리는 시간은 시간표로 알 수 없어 안을 내지 않습니다.',
  unknown: '앞뒤 정류장을 바로 이어 간 기록이 없어 안을 내지 않습니다.',
  small: '줄어드는 시간이 3분이 안 되어 그대로 둡니다.',
  empty: '',
  dropoff: '하차만 있는 줄이라 탑승 시각 안이 없습니다.',
  hour: '늦추면 시(時)가 바뀌는 줄이 있어 안을 내지 않습니다.',
};

/**
 * 선생님이 볼 내용. 대상 줄마다 지금 상태와, 그 정류장이 비면 앞 정류장을 늦추는 안.
 * → [{ day, id, slot, vehicle, time, location, state, note, proposal: null | { key, delay, stop, rows: [{ day, id, stop, from, to }] } }]
 */
export const withdrawalReview = ({ request, schedule, days, today = '' }) => {
  if (!isWithdrawalRequest(request)) return [];
  const leaving = (request.withdrawRows || []).map(row => ({ day: row.day, id: row.id }));
  const remaining = scheduleRecords({ schedule, days, today, exclude: leaving });
  return (request.withdrawRows || []).map(row => {
    const { state, entry } = rowState(request, schedule, row);
    const source = state === 'other' || !entry ? { slot: row.slot, vehicle: row.vehicle, time: row.time, location: row.location } : entry;
    const base = { day: row.day, id: row.id, slot: source.slot || '', vehicle: source.vehicle || '', time: source.time || '', location: source.location || '', state };
    if (!days.includes(row.day)) return { ...base, note: '', proposal: null };
    const record = toRecord({ ...source, id: row.id }, row.day);
    if (!record || !record.hasPickup || record.pickupTime === null || !/^\d호$/.test(record.pickupVehicle || '')) return { ...base, note: reasonText.dropoff, proposal: null };
    const plan = removalPlan(remaining, { day: row.day, start: record.start }, record.pickupVehicle, record.pickup, record.pickupTime);
    if (!plan.delay) return { ...base, note: reasonText[plan.reason] || '', proposal: null };
    const moved = new Set(plan.stops);
    const rows = remaining.filter(r => r.day === row.day && r.start === record.start && r.pickupVehicle === record.pickupVehicle && r.pickup && moved.has(r.pickup))
      .sort((a, b) => a.pickupTime - b.pickupTime || (String(a.id) < String(b.id) ? -1 : 1))
      .map(r => ({ day: r.day, id: r.id, stop: r.pickup, from: formatTime(r.pickupTime), to: formatTime(r.pickupTime + plan.delay) }));
    if (!rows.length) return { ...base, note: '', proposal: null };
    if (!rows.every(x => x.from.split(':')[0] === x.to.split(':')[0])) return { ...base, note: reasonText.hour, proposal: null };
    return { ...base, note: '', proposal: { key: `${row.day}::${row.id}`, delay: plan.delay, stop: record.pickup, rows } };
  });
};

/**
 * 선생님 확인. 아직 종료일이 안 들어간 줄이 있으면 넣고, 고른 안(proposalKeys)의 시각을 바꾸고, 요청을 처리 완료로 바꾼다.
 * → { operations, requestUpdate, audit, summary } | { skip }
 */
export const planWithdrawalConfirm = ({ request, schedule, days, today = '', proposalKeys = [], timestamp = new Date().toISOString() }) => {
  if (!usable(request)) return { skip: '대기 중인 퇴원 요청이 아님' };
  const { operations, befores } = endOperations(request, schedule, today);
  const chosen = new Set(proposalKeys);
  const edits = new Map(); // 같은 줄이 두 안에 걸리면 처음 것만 쓴다
  for (const item of withdrawalReview({ request, schedule, days, today })) {
    if (!item.proposal || !chosen.has(item.proposal.key)) continue;
    for (const move of item.proposal.rows) if (!edits.has(`${move.day}::${move.id}`)) edits.set(`${move.day}::${move.id}`, move);
  }
  for (const move of edits.values()) {
    const entry = findEntry(schedule, move.day, move.id);
    if (!entry) continue;
    operations.push({ type: 'update', day: move.day, id: entry.id, updates: { time: move.to } });
    befores.push({ day: move.day, entry: { ...entry } });
  }
  return {
    operations,
    requestUpdate: { status: '배차완료', processedAt: timestamp, vehicle: '', time: '' },
    summary: edits.size ? `다른 원생 ${edits.size}명 시각 변경` : '시각 그대로',
    audit: {
      action: '퇴원 확인', category: 'dispatch', target: target(request),
      before: { status: '대기중' }, after: { status: '배차완료', endDate: request.endDate, timeChanged: edits.size },
      undoPayload: { type: 'dispatch_undo', reqId: request.id, reqBefore: { status: '대기중', processedAt: '', vehicle: '', time: '' }, addedEntryIds: [], scheduleBefores: befores },
    },
  };
};

/**
 * 등록 취소(잘못 올린 경우). 이 요청이 넣은 종료일을 등록 전 값으로 돌리고 요청을 반려로 바꾼다.
 * 이미 시간표에서 빠진 줄은 되살리지 않는다(휴지통·수정내역에서 사람이 한다).
 * → { operations, requestUpdate, audit, gone } | { skip }
 */
export const planWithdrawalCancel = ({ request, schedule, timestamp = new Date().toISOString() }) => {
  if (!usable(request)) return { skip: '대기 중인 퇴원 요청이 아님' };
  const operations = [];
  const befores = [];
  let gone = 0;
  for (const row of request.withdrawRows || []) {
    const { state, entry } = rowState(request, schedule, row);
    if (state === 'gone') { gone += 1; continue; }
    if (state !== 'applied' || entry.endDate !== request.endDate || entry.endDate === (row.prevEndDate || '')) continue;
    operations.push({ type: 'update', day: row.day, id: entry.id, updates: { endDate: row.prevEndDate || '' } });
    befores.push({ day: row.day, entry: { ...entry } });
  }
  return {
    operations, gone,
    requestUpdate: { status: '반려', rejectReason: '퇴원 등록 취소', processedAt: timestamp },
    audit: {
      action: '퇴원 등록 취소', category: 'dispatch', target: target(request),
      before: { status: '대기중', endDate: request.endDate }, after: { status: '반려' },
      undoPayload: { type: 'dispatch_undo', reqId: request.id, reqBefore: { status: '대기중', rejectReason: '', processedAt: '' }, addedEntryIds: [], scheduleBefores: befores },
    },
  };
};
