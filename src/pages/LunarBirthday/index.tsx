import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Cake, CalendarDays, Sparkles, X } from 'lucide-react';
import { Link } from 'react-router-dom';
import {
  formatLunarDate,
  formatLunarDay,
  getBirthdayPlan,
  parseDateInput,
} from './lunar';
import type { BirthdayYear } from './lunar';
import styles from './index.module.less';

const YEAR_LABELS = ['今年', '明年', '后年', '大后年'];
const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const ITEM_HEIGHT = 42;

type DateParts = {
  year: number;
  month: number;
  day: number;
};

function classNames(...names: Array<string | false | undefined>): string {
  return names.filter(Boolean).join(' ');
}

function formatGregorian(date: Date): string {
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`;
}

function dayDifference(target: Date, today: Date): number {
  const from = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const to = new Date(target.getFullYear(), target.getMonth(), target.getDate());
  return Math.round((to.getTime() - from.getTime()) / 86_400_000);
}

function maxDayOf(month: number, year: number): number {
  if (!month) return 31;
  if (month === 2) {
    const leap = year ? (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0 : true;
    return leap ? 29 : 28;
  }
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

function toDateValue(date: DateParts): string {
  return `${date.year}-${String(date.month).padStart(2, '0')}-${String(date.day).padStart(2, '0')}`;
}

function formatDateParts(date: DateParts): string {
  return `${date.year}年${date.month}月${date.day}日`;
}

type WheelColumnProps = {
  label: string;
  unit: string;
  options: number[];
  value: number;
  onChange: (value: number) => void;
};

function WheelColumn({ label, unit, options, value, onChange }: WheelColumnProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef(0);

  useEffect(() => {
    const node = scrollRef.current;
    if (!node) return;
    const index = Math.max(0, options.indexOf(value));
    node.scrollTop = index * ITEM_HEIGHT;
  }, []);

  useEffect(
    () => () => {
      cancelAnimationFrame(frameRef.current);
    },
    [],
  );

  function handleScroll(): void {
    if (frameRef.current) return;
    frameRef.current = requestAnimationFrame(() => {
      frameRef.current = 0;
      const node = scrollRef.current;
      if (!node) return;
      const index = Math.max(
        0,
        Math.min(options.length - 1, Math.round(node.scrollTop / ITEM_HEIGHT)),
      );
      if (options[index] !== value) onChange(options[index]);
    });
  }

  function chooseOption(option: number): void {
    const index = options.indexOf(option);
    scrollRef.current?.scrollTo({ top: index * ITEM_HEIGHT, behavior: 'smooth' });
    onChange(option);
  }

  return (
    <div className={styles.wheelColumn} aria-label={label}>
      <span className={styles.wheelLabel}>{unit}</span>
      <div className={styles.wheelBody}>
        <span className={styles.wheelHighlight} />
        <span className={styles.wheelFadeTop} />
        <span className={styles.wheelFadeBottom} />
        <div className={styles.wheelViewport} ref={scrollRef} onScroll={handleScroll}>
          <div className={styles.wheelTrack}>
            {options.map((option) => (
              <button
                type="button"
                className={classNames(styles.wheelOption, option === value && styles.isActive)}
                aria-label={`${option}${unit}${option === value ? '，已选择' : ''}`}
                key={option}
                onClick={() => chooseOption(option)}
              >
                {option}
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

function fallbackNote(year: BirthdayYear, birthDay: number): string {
  const notes: string[] = [];
  if (year.usedLeapFallback) notes.push('该年无对应闰月，按平月计算');
  if (year.usedShortMonthFallback) {
    notes.push(`该月无${formatLunarDay(birthDay)}，按${formatLunarDay(year.lunar.day)}计算`);
  }
  return notes.join(' · ');
}

function LunarBirthdayPage() {
  const [today] = useState(() => new Date());
  const [selectedDate, setSelectedDate] = useState<DateParts | null>(null);
  const [draftDate, setDraftDate] = useState<DateParts>(() => ({
    year: new Date().getFullYear(),
    month: 1,
    day: 1,
  }));
  const [pickerOpen, setPickerOpen] = useState(false);

  useEffect(() => {
    document.title = '农历生日 · Daily Tools';
  }, []);

  useEffect(() => {
    if (!pickerOpen) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setPickerOpen(false);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [pickerOpen]);

  const years = Array.from(
    { length: today.getFullYear() - 1899 },
    (_, index) => today.getFullYear() - index,
  );
  const months = Array.from({ length: 12 }, (_, index) => index + 1);
  const days = Array.from(
    { length: maxDayOf(draftDate.month, draftDate.year) },
    (_, index) => index + 1,
  );

  const birthday = useMemo(() => {
    return selectedDate ? parseDateInput(toDateValue(selectedDate)) : null;
  }, [selectedDate]);

  const plan = useMemo(() => {
    if (!birthday) return null;
    return getBirthdayPlan(birthday, today.getFullYear());
  }, [birthday, today]);

  const nextIndex = plan
    ? plan.years.findIndex((year) => dayDifference(year.date, today) >= 0)
    : -1;

  const draftCandidate = parseDateInput(toDateValue(draftDate));
  const endOfToday = new Date(
    today.getFullYear(),
    today.getMonth(),
    today.getDate(),
    23,
    59,
    59,
  );
  const draftInvalid = !draftCandidate || draftCandidate > endOfToday;

  function updateDraftDate(part: keyof DateParts, next: number): void {
    setDraftDate((current) => {
      const updated = { ...current, [part]: next };
      const limit = maxDayOf(updated.month, updated.year);
      if (updated.day > limit) updated.day = limit;
      return updated;
    });
  }

  function openPicker(): void {
    setDraftDate(
      selectedDate ?? {
        year: today.getFullYear(),
        month: 1,
        day: 1,
      },
    );
    setPickerOpen(true);
  }

  function confirmDate(): void {
    if (draftInvalid) return;
    setSelectedDate(draftDate);
    setPickerOpen(false);
  }

  return (
    <main className="app-shell">
      <header className="topbar">
        <Link className="brand" to="/" aria-label="Daily Tools 首页">
          <span className="brand-mark">
            <Cake size={19} strokeWidth={1.9} />
          </span>
          <span>Daily Tools</span>
          <span className="brand-tag">LUNAR BIRTHDAY</span>
        </Link>
        <Link className={styles.backLink} to="/" aria-label="返回全部工具">
          <ArrowLeft size={14} />
          <span>全部工具</span>
        </Link>
        <span className={styles.yearTag}>{today.getFullYear()} · 本地换算</span>
      </header>

      <section className={styles.intro}>
        <div>
          <p className="eyebrow">
            <span>04</span> 农历生日
          </p>
          <h1>
            生日，也可以
            <br />
            <em>按农历</em>记。
          </h1>
        </div>
        <p className={styles.introCopy}>
          选择阳历出生日期，立刻换算成农历生日，并列出今年和未来三年的对应公历日期。
        </p>
      </section>

      <section className={styles.workspace}>
        <aside className={styles.inputPanel}>
          <div className={styles.panelHead}>
            <span className={styles.panelTitle}>
              <CalendarDays size={15} />
              阳历生日
            </span>
            <span className={styles.panelMeta}>Y-M-D</span>
          </div>

          <div className={styles.inputBody}>
            <p className={styles.fieldLabel}>出生日期</p>
            <button
              type="button"
              className={styles.dateTrigger}
              onClick={openPicker}
              aria-haspopup="dialog"
            >
              {[
                { value: selectedDate?.year, unit: '年' },
                { value: selectedDate?.month, unit: '月' },
                { value: selectedDate?.day, unit: '日' },
              ].map((part) => (
                <span
                  className={classNames(
                    styles.dateSegment,
                    !selectedDate && styles.isPlaceholder,
                  )}
                  key={part.unit}
                >
                  <b>{part.value ?? '—'}</b>
                  <small>{part.unit}</small>
                </span>
              ))}
              <span className={styles.triggerIcon}>
                <CalendarDays size={17} />
              </span>
            </button>
            <p className={styles.inputHint}>只在本机计算，不会上传生日信息。</p>

            {plan && birthday && (
              <div className={styles.identityCard}>
                <span className={styles.identityLabel}>你的农历生日</span>
                <strong>{formatLunarDate(plan.birthLunar)}</strong>
                <p>
                  {formatGregorian(birthday)}出生
                  {plan.birthLunar.isLeapMonth && <span> · 闰月</span>}
                </p>
              </div>
            )}
          </div>
        </aside>

        <section className={styles.resultsPanel} aria-live="polite">
          <div className={styles.panelHead}>
            <span className={styles.panelTitle}>
              <Cake size={15} />
              未来四年
            </span>
            <span className={styles.panelMeta}>
              {plan ? `${plan.years.length} 个日期` : '等待生日'}
            </span>
          </div>

          {plan ? (
            <ol className={styles.birthdayList}>
              {plan.years.map((year, index) => {
                const difference = dayDifference(year.date, today);
                const note = fallbackNote(year, plan.birthLunar.day);
                const status =
                  difference === 0
                    ? '就是今天'
                    : difference > 0
                      ? `还有 ${difference} 天`
                      : `已过 ${Math.abs(difference)} 天`;

                return (
                  <li
                    className={classNames(
                      styles.birthdayRow,
                      index === nextIndex && styles.isNext,
                      difference === 0 && styles.isToday,
                    )}
                    key={year.calendarYear}
                  >
                    <div className={styles.yearBadge}>
                      <span>{YEAR_LABELS[index]}</span>
                      <strong>{year.calendarYear}</strong>
                    </div>
                    <div className={styles.dateBlock}>
                      <p className={styles.gregorian}>
                        {formatGregorian(year.date)}
                        <span>{WEEKDAYS[year.date.getDay()]}</span>
                      </p>
                      <p className={styles.lunarLine}>农历 {formatLunarDate(year.lunar)}</p>
                      {note && <p className={styles.note}>{note}</p>}
                    </div>
                    <div className={styles.status}>
                      <strong>{status}</strong>
                      <span>
                        {difference === 0
                          ? '生日快乐'
                          : difference > 0
                            ? '即将到来'
                            : '今年已过'}
                      </span>
                    </div>
                  </li>
                );
              })}
            </ol>
          ) : (
            <div className={styles.emptyState}>
              <span className={styles.emptyIcon}>
                <Sparkles size={22} strokeWidth={1.6} />
              </span>
              <strong>先选一个生日</strong>
              <p>选好日期后，这里会出现你的农历生日和未来三年的对应日期。</p>
            </div>
          )}
        </section>
      </section>

      <footer className={styles.pageFoot}>
        <span>LOCAL CALENDAR</span>
        <span>
          按中国农历计算
          {plan?.birthLunar.isLeapMonth && ' · 无对应闰月时按平月同日计算'}
        </span>
      </footer>

      {pickerOpen && (
        <div className={styles.sheetBackdrop} onPointerDown={() => setPickerOpen(false)}>
          <section
            className={styles.dateSheet}
            role="dialog"
            aria-modal="true"
            aria-labelledby="birthday-picker-title"
            onPointerDown={(event) => event.stopPropagation()}
          >
            <span className={styles.sheetHandle} />
            <header className={styles.sheetHead}>
              <div>
                <span id="birthday-picker-title">选择出生日期</span>
                <strong>{formatDateParts(draftDate)}</strong>
              </div>
              <button
                type="button"
                className={styles.sheetClose}
                aria-label="关闭日期选择器"
                onClick={() => setPickerOpen(false)}
              >
                <X size={17} />
              </button>
            </header>

            <div className={styles.wheelGrid}>
              <WheelColumn
                label="出生年份"
                unit="年"
                options={years}
                value={draftDate.year}
                onChange={(year) => updateDraftDate('year', year)}
              />
              <WheelColumn
                label="出生月份"
                unit="月"
                options={months}
                value={draftDate.month}
                onChange={(month) => updateDraftDate('month', month)}
              />
              <WheelColumn
                key={`${draftDate.year}-${draftDate.month}`}
                label="出生日期"
                unit="日"
                options={days}
                value={draftDate.day}
                onChange={(day) => updateDraftDate('day', day)}
              />
            </div>

            <div className={styles.sheetFoot}>
              <span className={styles.sheetHint} data-invalid={draftInvalid}>
                {draftInvalid ? '请选择今天之前的日期' : '滑动选择，点确定保存'}
              </span>
              <div className={styles.sheetActions}>
                <button type="button" onClick={() => setPickerOpen(false)}>
                  取消
                </button>
                <button
                  type="button"
                  className={styles.confirmButton}
                  disabled={draftInvalid}
                  onClick={confirmDate}
                >
                  确定
                </button>
              </div>
            </div>
          </section>
        </div>
      )}
    </main>
  );
}

export default LunarBirthdayPage;
