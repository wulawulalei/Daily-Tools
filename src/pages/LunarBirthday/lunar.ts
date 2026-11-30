const LUNAR_LOCALE = 'zh-CN-u-ca-chinese-nu-latn';
const CHINA_TIME_ZONE = 'Asia/Shanghai';

const LUNAR_MONTHS: Record<string, number> = {
  正月: 1,
  一月: 1,
  二月: 2,
  三月: 3,
  四月: 4,
  五月: 5,
  六月: 6,
  七月: 7,
  八月: 8,
  九月: 9,
  十月: 10,
  十一月: 11,
  十二月: 12,
  冬月: 11,
  腊月: 12,
};

const lunarFormatter = new Intl.DateTimeFormat(LUNAR_LOCALE, {
  year: 'numeric',
  month: 'long',
  day: 'numeric',
  timeZone: CHINA_TIME_ZONE,
});

export type LunarDate = {
  year: number;
  yearName: string;
  month: number;
  monthName: string;
  day: number;
  isLeapMonth: boolean;
};

export type BirthdayYear = {
  calendarYear: number;
  date: Date;
  lunar: LunarDate;
  usedLeapFallback: boolean;
  usedShortMonthFallback: boolean;
};

export type BirthdayPlan = {
  birthLunar: LunarDate;
  years: BirthdayYear[];
};

function parseLunarMonth(value: string): {
  month: number;
  monthName: string;
  isLeapMonth: boolean;
} {
  const isLeapMonth = value.startsWith('闰');
  const monthName = isLeapMonth ? value.slice(1) : value;
  const month = LUNAR_MONTHS[monthName];
  if (!month) throw new Error(`无法识别农历月份：${value}`);
  return { month, monthName, isLeapMonth };
}

export function toLunarDate(date: Date): LunarDate {
  const parts = Object.fromEntries(
    lunarFormatter
      .formatToParts(date)
      .filter((part) => part.type !== 'literal')
      .map((part) => [part.type, part.value]),
  );
  const year = Number(parts.relatedYear || parts.year);
  const day = Number(parts.day);
  const month = parseLunarMonth(parts.month);

  if (!Number.isFinite(year) || !Number.isFinite(day)) {
    throw new Error('无法换算农历日期');
  }

  return {
    year,
    yearName: parts.yearName || '',
    month: month.month,
    monthName: month.monthName,
    day,
    isLeapMonth: month.isLeapMonth,
  };
}

export function parseDateInput(value: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(year, month - 1, day, 12);

  if (
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day
  ) {
    return null;
  }

  return date;
}

function findBirthdayInYear(calendarYear: number, birthday: LunarDate): BirthdayYear | null {
  let regular: { date: Date; lunar: LunarDate } | null = null;
  let leap: { date: Date; lunar: LunarDate } | null = null;
  const cursor = new Date(calendarYear, 0, 1, 12);

  while (cursor.getFullYear() === calendarYear) {
    const lunar = toLunarDate(cursor);
    if (lunar.month === birthday.month && lunar.day <= birthday.day) {
      const key = lunar.isLeapMonth ? 'leap' : 'regular';
      const current = key === 'leap' ? leap : regular;
      if (!current || lunar.day > current.lunar.day) {
        const candidate = { date: new Date(cursor), lunar };
        if (key === 'leap') leap = candidate;
        else regular = candidate;
      }
    }
    cursor.setDate(cursor.getDate() + 1);
  }

  const usedLeapFallback = birthday.isLeapMonth && !leap;
  const selected = birthday.isLeapMonth && leap ? leap : regular;
  if (!selected) return null;

  return {
    calendarYear,
    date: selected.date,
    lunar: selected.lunar,
    usedLeapFallback,
    usedShortMonthFallback: selected.lunar.day !== birthday.day,
  };
}

export function getBirthdayPlan(
  birthDate: Date,
  startYear: number,
  yearCount = 4,
): BirthdayPlan {
  const birthLunar = toLunarDate(birthDate);
  const years: BirthdayYear[] = [];

  for (let offset = 0; offset < yearCount; offset += 1) {
    const result = findBirthdayInYear(startYear + offset, birthLunar);
    if (result) years.push(result);
  }

  return { birthLunar, years };
}

const CHINESE_DIGITS = ['', '一', '二', '三', '四', '五', '六', '七', '八', '九'];

export function formatLunarDay(day: number): string {
  if (day === 10) return '初十';
  if (day < 10) return `初${CHINESE_DIGITS[day]}`;
  if (day < 20) return `十${CHINESE_DIGITS[day - 10]}`;
  if (day === 20) return '二十';
  if (day < 30) return `廿${CHINESE_DIGITS[day - 20]}`;
  return '三十';
}

export function formatLunarDate(lunar: LunarDate): string {
  const year = lunar.yearName || `${lunar.year}`;
  const leap = lunar.isLeapMonth ? '闰' : '';
  return `${year}年${leap}${lunar.monthName}${formatLunarDay(lunar.day)}`;
}
