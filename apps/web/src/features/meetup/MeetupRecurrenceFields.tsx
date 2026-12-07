import type { MeetupRecurrenceFrequency } from '@talkgo/contracts/meetup';
import styles from './MeetupProposalDialog.module.scss';

const weekdays = [
  { value: 1, label: '월' }, { value: 2, label: '화' }, { value: 3, label: '수' },
  { value: 4, label: '목' }, { value: 5, label: '금' }, { value: 6, label: '토' }, { value: 0, label: '일' },
];

export function MeetupRecurrenceFields({ startLocal, enabled, onEnabledChange, frequency, onFrequencyChange, selectedWeekdays, onWeekdaysChange, endMode, onEndModeChange, untilLocal, onUntilChange, count, onCountChange, skipHolidays, onSkipHolidaysChange }: {
  startLocal: string; enabled: boolean; onEnabledChange: (value: boolean) => void;
  frequency: MeetupRecurrenceFrequency; onFrequencyChange: (value: MeetupRecurrenceFrequency) => void;
  selectedWeekdays: number[]; onWeekdaysChange: (value: number[]) => void;
  endMode: 'count' | 'until'; onEndModeChange: (value: 'count' | 'until') => void;
  untilLocal: string; onUntilChange: (value: string) => void;
  count: string; onCountChange: (value: string) => void;
  skipHolidays: boolean; onSkipHolidaysChange: (value: boolean) => void;
}) {
  const anchorDay = startLocal ? new Date(startLocal).getDay() : null;
  return <fieldset className={styles.recurrenceBox}>
    <legend><label><input type="checkbox" checked={enabled} disabled={!startLocal} onChange={(event) => {
      onEnabledChange(event.target.checked);
      if (event.target.checked && anchorDay !== null && !selectedWeekdays.includes(anchorDay)) onWeekdaysChange([...selectedWeekdays, anchorDay].sort());
    }} /><span>반복 모임</span></label></legend>
    {!startLocal && <p className={styles.recurrenceHint}>첫 일정의 시작 시각을 정하면 반복 규칙을 설정할 수 있습니다.</p>}
    {enabled && <div className={styles.recurrenceFields}>
      <label className={styles.recurrenceRow}><span>반복 주기</span><select value={frequency} onChange={(event) => onFrequencyChange(event.target.value as MeetupRecurrenceFrequency)}><option value="WEEKLY">매주</option><option value="BIWEEKLY">격주</option><option value="MONTHLY">매월</option></select></label>
      <div className={styles.recurrenceRow}><span>반복 요일</span><div className={styles.weekdayOptions}>{weekdays.map(({ value, label }) => <label key={value}><input type="checkbox" checked={value === anchorDay || selectedWeekdays.includes(value)} disabled={value === anchorDay} onChange={(event) => onWeekdaysChange(event.target.checked ? [...new Set([...selectedWeekdays, value])].sort() : selectedWeekdays.filter((day) => day !== value))} /><span>{label}</span></label>)}</div></div>
      <label className={styles.recurrenceRow}><span>종료 조건</span><select value={endMode} onChange={(event) => onEndModeChange(event.target.value as 'count' | 'until')}><option value="count">반복 횟수</option><option value="until">종료 날짜</option></select></label>
      {endMode === 'count' ? <label className={styles.recurrenceRow}><span>총 횟수</span><input type="number" min="1" max="100" value={count} onChange={(event) => onCountChange(event.target.value)} required /></label>
        : <label className={styles.recurrenceRow}><span>종료 날짜</span><input type="datetime-local" value={untilLocal} onChange={(event) => onUntilChange(event.target.value)} required /></label>}
      <label className={styles.holidayOption}><input type="checkbox" checked={skipHolidays} onChange={(event) => onSkipHolidaysChange(event.target.checked)} /><span>공휴일은 건너뛰기</span></label>
      <p className={styles.recurrenceHint}>요일은 첫 일정의 요일을 포함해야 합니다. 종료일은 첫 일정부터 1년 이내, 반복 횟수는 최대 100회입니다.</p>
    </div>}
  </fieldset>;
}
