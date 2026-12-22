import { dateOnly, getMakeupScheduleFields, getScheduleDayForServiceDate } from './makeupPolicy.js';

const isMakeupRequest = request => request?.type === '보강' || request?.isBogang === true;

export const createDispatchGate = () => {
  let active = false;
  return {
    enter() {
      if (active) return false;
      active = true;
      return true;
    },
    leave() { active = false; },
    isActive() { return active; },
  };
};

const getLocalToday = () => {
  const date = new Date();
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0'),
  ].join('-');
};

export const getPreviousWeeklyDate = startDate => {
  const value = dateOnly(startDate);
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return '';
  const previous = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  previous.setDate(previous.getDate() - 7);
  return [
    previous.getFullYear(),
    String(previous.getMonth() + 1).padStart(2, '0'),
    String(previous.getDate()).padStart(2, '0'),
  ].join('-');
};

export const shouldRemoveRetiredEntry = (endDate, today = getLocalToday()) => {
  const end = dateOnly(endDate);
  const reference = dateOnly(today);
  return Boolean(end && reference && end < reference);
};

export const getRetirementOperation = ({ day, id, endDate, today } = {}) => (
  !endDate || shouldRemoveRetiredEntry(endDate, today)
    ? { type: 'remove', day, id }
    : { type: 'update', day, id, updates: { endDate: dateOnly(endDate) } }
);

export const canProceedWithoutOriginalEntry = (request, today = getLocalToday()) => {
  if (request?.type !== '변경' || !dateOnly(request?.startDate)) return false;
  const transitionEnd = dateOnly(request?.endDate) || getPreviousWeeklyDate(request.startDate);
  return shouldRemoveRetiredEntry(transitionEnd, today);
};

export const isSelectableScheduleChangeSource = (entry, today = getLocalToday()) => (
  !shouldRemoveRetiredEntry(entry?.endDate, today)
);

/** @param {{schedule?: Record<string, any[]>, days?: string[], requestId?: string}} options */
export const findDispatchEntriesForRequest = ({ schedule = {}, days, requestId } = {}) => {
  const id = String(requestId || '').trim();
  if (!id) return [];
  const sourceDays = Array.isArray(days) ? days : Object.keys(schedule || {});
  return sourceDays.flatMap(day => (
    Array.isArray(schedule?.[day])
      ? schedule[day]
        .filter(entry => String(entry?.requestId || '').trim() === id)
        .map(entry => ({ day, entry }))
      : []
  ));
};

export const shouldSplitRoundDispatch = ({ serviceType, pickupVehicle, dropoffVehicle }) => (
  serviceType === 'round'
  && String(pickupVehicle || '') !== String(dropoffVehicle || pickupVehicle || '')
);

export const getDispatchScheduleFields = (request, specialMode = false) => (
  isMakeupRequest(request)
    ? getMakeupScheduleFields(request.serviceDate, specialMode)
    : {}
);

export const canDispatchRequest = (request, today = getLocalToday(), specialMode = false) => {
  if (!isMakeupRequest(request)) return true;

  try {
    const serviceDate = dateOnly(request.serviceDate);
    getMakeupScheduleFields(serviceDate, specialMode);
    return serviceDate.length === 10 && serviceDate >= dateOnly(today);
  } catch {
    return false;
  }
};

export const shouldReplaceExistingSchedule = request => request?.type === '신규';

/** @param {{request?: any, edits?: any, specialMode?: boolean}} options */
export const normalizeDispatchRequestEdit = ({ request = {}, edits = {}, specialMode = false } = {}) => {
  const nextEdits = { ...(edits || {}) };
  if (!isMakeupRequest(request)) return nextEdits;
  return {
    ...nextEdits,
    ...getScheduleDayForServiceDate(request.serviceDate, specialMode),
  };
};

export const completeDispatchAfterSchedule = ({
  requestType,
  operations,
  applyScheduleChanges,
  persistScheduleChanges,
  completeRequest,
  afterSuccess,
}) => {
  const action = requestType === '변경'
    ? '배차 변경 반영'
    : requestType === '보강'
      ? '보강 배차 반영'
      : '신규 배차 반영';
  if (applyScheduleChanges(operations, { action }) !== true) return false;
  const finish = () => {
    completeRequest();
    afterSuccess();
    return true;
  };
  if (typeof persistScheduleChanges !== 'function') return finish();
  return Promise.resolve(persistScheduleChanges()).then(persisted => (
    persisted === true ? finish() : false
  ));
};

export const completeAtomicDispatch = async ({ commit, payload, afterSuccess }) => {
  if (await commit(payload) !== true) return false;
  afterSuccess();
  return true;
};
