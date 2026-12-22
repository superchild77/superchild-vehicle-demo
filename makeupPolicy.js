const WEEKDAY_SHORTS = ['일', '월', '화', '수', '목', '금', '토'];
const REGULAR_DAYS = ['일요일', '월요일', '화요일', '수요일', '목요일', '금요일', '토요일'];

export const dateOnly = value => {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return '';
    return [
      value.getFullYear(),
      String(value.getMonth() + 1).padStart(2, '0'),
      String(value.getDate()).padStart(2, '0'),
    ].join('-');
  }
  return String(value || '').slice(0, 10);
};

const parseLocalDate = value => {
  const text = dateOnly(value);
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!match) throw new Error('INVALID_MAKEUP_DATE');

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(year, month - 1, day);
  if (
    date.getFullYear() !== year
    || date.getMonth() !== month - 1
    || date.getDate() !== day
  ) {
    throw new Error('INVALID_MAKEUP_DATE');
  }
  return { date, text };
};

export const getScheduleDayForServiceDate = (serviceDate, specialMode = false) => {
  const { date } = parseLocalDate(serviceDate);
  const weekday = WEEKDAY_SHORTS[date.getDay()];

  if (specialMode) {
    if (['월', '수', '금'].includes(weekday)) {
      return { day: '월수금', activeWeekdays: [weekday] };
    }
    if (['화', '목'].includes(weekday)) {
      return { day: '화목', activeWeekdays: [weekday] };
    }
    throw new Error('UNSUPPORTED_MAKEUP_WEEKDAY');
  }

  if (weekday === '일') throw new Error('UNSUPPORTED_MAKEUP_WEEKDAY');

  return { day: REGULAR_DAYS[date.getDay()] };
};

export const getMakeupScheduleFields = (serviceDate, specialMode = false) => {
  const { text } = parseLocalDate(serviceDate);
  const scheduleDay = getScheduleDayForServiceDate(text, specialMode);

  return {
    isBogang: true,
    startDate: text,
    expireDate: text,
    ...(scheduleDay.activeWeekdays ? { activeWeekdays: scheduleDay.activeWeekdays } : {}),
  };
};

export const isMakeupActiveOnDate = (entry, referenceDate) => (
  !entry?.isBogang
  || !entry?.expireDate
  || dateOnly(entry.expireDate) === dateOnly(referenceDate)
);

export const filterEntriesForReferenceDate = (entries, referenceDate) => (
  Array.isArray(entries)
    ? entries.filter(entry => isMakeupActiveOnDate(entry, referenceDate))
    : []
);

export const filterEntriesForTimetableView = (entries, selectedDate = '') => (
  dateOnly(selectedDate)
    ? filterEntriesForReferenceDate(entries, selectedDate)
    : Array.isArray(entries) ? entries : []
);
