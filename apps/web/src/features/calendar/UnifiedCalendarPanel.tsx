import { useCallback, useEffect, useMemo, useState } from 'react';
import type { Auth } from 'firebase/auth';
import type { Functions } from 'firebase/functions';
import type { ListUnifiedCalendarRequest, UnifiedCalendarItem, UnifiedCalendarResult } from '@talkgo/contracts/meetup';
import { callWorkspace } from '../workspace/workspaceApi';
import styles from './UnifiedCalendarPanel.module.scss';

const dayNames = ['일', '월', '화', '수', '목', '금', '토'];
const categoryLabels = { TASK_DEADLINE: '업무 마감', MEETING: '회의', MEETUP: '모임' } as const;
const dateFormatter = new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', year: 'numeric', month: 'numeric', day: 'numeric' });
const timeFormatter = new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', hour: 'numeric', minute: '2-digit' });

function dateKey(value: Date): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(value);
  const fields = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${fields.year}-${fields.month}-${fields.day}`;
}

function currentKstMonth(): Date {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit' }).formatToParts(new Date());
  const fields = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return new Date(Date.UTC(Number(fields.year), Number(fields.month) - 1, 1));
}

function kstRange(month: Date) {
  const year = month.getUTCFullYear(); const monthIndex = month.getUTCMonth();
  return {
    startsAt: new Date(Date.UTC(year, monthIndex, 1) - 9 * 60 * 60_000).toISOString(),
    endsAt: new Date(Date.UTC(year, monthIndex + 1, 1) - 9 * 60 * 60_000).toISOString(),
  };
}

function monthLabel(month: Date) { return new Intl.DateTimeFormat('ko-KR', { timeZone: 'UTC', year: 'numeric', month: 'long' }).format(month); }

export function UnifiedCalendarPanel({ auth, functions }: { auth: Auth; functions: Functions }) {
  const [month, setMonth] = useState(currentKstMonth);
  const [selectedDate, setSelectedDate] = useState(() => dateKey(new Date()));
  const [items, setItems] = useState<UnifiedCalendarItem[]>([]);
  const [busyIntervals, setBusyIntervals] = useState<UnifiedCalendarResult['busyIntervals']>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const range = useMemo(() => kstRange(month), [month]);

  const load = useCallback(async (cursor: string | null, append: boolean) => {
    append ? setLoadingMore(true) : setLoading(true);
    setError('');
    try {
      const input: ListUnifiedCalendarRequest = { ...range, cursor };
      const result = await callWorkspace<UnifiedCalendarResult>(auth, functions, 'listMyUnifiedCalendar', input as unknown as Record<string, unknown>);
      setItems((current) => append ? [...current, ...result.items] : result.items);
      setBusyIntervals((current) => append ? [...current, ...result.busyIntervals] : result.busyIntervals);
      setNextCursor(result.nextCursor);
    } catch { setError('내 일정을 불러오지 못했습니다. 연결과 워크스페이스 멤버십을 확인해 주세요.'); }
    finally { setLoading(false); setLoadingMore(false); }
  }, [auth, functions, range]);

  useEffect(() => { setItems([]); setBusyIntervals([]); setNextCursor(null); void load(null, false); }, [load, attempt]);
  useEffect(() => { setSelectedDate(dateKey(new Date(Date.UTC(month.getUTCFullYear(), month.getUTCMonth(), 1, 12)))); }, [month]);

  const cells = useMemo(() => {
    const firstDay = Date.UTC(month.getUTCFullYear(), month.getUTCMonth(), 1, 12);
    const offset = new Date(firstDay).getUTCDay();
    return Array.from({ length: 42 }, (_, index) => new Date(firstDay + (index - offset) * 86_400_000));
  }, [month]);
  const itemDates = useMemo(() => {
    const map = new Map<string, UnifiedCalendarItem[]>();
    for (const item of items) {
      const current = new Date(item.startsAt);
      const end = Date.parse(item.endsAt);
      for (let count = 0; current.getTime() < end && count < 94; count += 1) {
        const key = dateKey(current);
        map.set(key, [...(map.get(key) ?? []), item]);
        const local = new Date(current.getTime() + 9 * 60 * 60_000);
        current.setTime(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() + 1) - 9 * 60 * 60_000);
      }
    }
    return map;
  }, [items]);
  const selectedItems = itemDates.get(selectedDate) ?? [];
  const selectedBusyCount = busyIntervals.filter((interval) => dateKey(new Date(interval.startsAt)) <= selectedDate && dateKey(new Date(Date.parse(interval.endsAt) - 1)) >= selectedDate).length;

  function changeMonth(offset: number) { setMonth((current) => new Date(Date.UTC(current.getUTCFullYear(), current.getUTCMonth() + offset, 1))); }

  return <section className={styles.page} aria-labelledby="personal-calendar-title">
    <header className={styles.heading}><p className={styles.eyebrow}>MY CALENDAR</p><h1 id="personal-calendar-title">내 일정</h1><p>내가 참여하는 업무 마감과 회의, 모임을 개인 일정으로 모아 봅니다.</p></header>
    <div className={styles.toolbar}><div className={styles.monthControl}><button type="button" aria-label="이전 달" onClick={() => changeMonth(-1)}>‹</button><h2>{monthLabel(month)}</h2><button type="button" aria-label="다음 달" onClick={() => changeMonth(1)}>›</button></div><div className={styles.privacy}><span aria-hidden="true">●</span> 개인 일정은 본인만 볼 수 있습니다</div></div>
    {error && <div className={styles.error} role="alert"><span>{error}</span><button type="button" onClick={() => setAttempt((value) => value + 1)}>다시 시도</button></div>}
    <div className={styles.calendar} aria-label={`${monthLabel(month)} 개인 일정`}>
      <div className={styles.weekdays}>{dayNames.map((day) => <span key={day}>{day}</span>)}</div>
      <div className={styles.grid}>{cells.map((date) => {
        const key = dateKey(date); const inMonth = date.getUTCMonth() === month.getUTCMonth(); const count = itemDates.get(key)?.length ?? 0;
        return <button type="button" key={key} className={`${styles.day} ${inMonth ? '' : styles.outside} ${selectedDate === key ? styles.selected : ''}`} aria-pressed={selectedDate === key} aria-label={`${dateFormatter.format(date)} 일정 ${count}개`} onClick={() => setSelectedDate(key)}>
          <span className={styles.dayNumber}>{date.getUTCDate()}</span>{count > 0 && <span className={styles.dayCount}>{count}개</span>}
        </button>;
      })}</div>
    </div>
    <div className={styles.legend}><span><i className={styles.busyDot} /> 일정 있음</span><span><i className={styles.freeDot} /> 여유</span></div>
    <section className={styles.detail} aria-live="polite" aria-labelledby="selected-day-title">
      <header><div><p className={styles.eyebrow}>SELECTED DAY</p><h2 id="selected-day-title">{dateFormatter.format(new Date(`${selectedDate}T12:00:00+09:00`))}</h2></div><span className={styles.availability}>{selectedBusyCount ? `바쁨 ${selectedBusyCount}구간` : '일정 없음 · 여유'}</span></header>
      {loading ? <p className={styles.empty}>일정을 불러오는 중입니다…</p> : selectedItems.length === 0 ? <p className={styles.empty}>이 날짜에는 등록된 일정이 없습니다.</p> : <ul>{selectedItems.map((item) => <li key={item.id}><span className={`${styles.category} ${styles[item.category]}`}>{categoryLabels[item.category]}</span><strong>{item.title}</strong><time>{item.allDay ? '하루 종일' : `${timeFormatter.format(new Date(item.startsAt))} – ${timeFormatter.format(new Date(item.endsAt))}`}</time></li>)}</ul>}
      {nextCursor && <button className={styles.moreButton} type="button" disabled={loadingMore} onClick={() => void load(nextCursor, true)}>{loadingMore ? '불러오는 중…' : '다른 워크스페이스 일정 더 불러오기'}</button>}
      <p className={styles.note}>busy/free는 제목·참석자·워크스페이스 출처 없이 내 일정의 시간 구간만 계산합니다.</p>
    </section>
  </section>;
}
