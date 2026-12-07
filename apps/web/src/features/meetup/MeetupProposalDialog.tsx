import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { Auth } from 'firebase/auth';
import type { Functions } from 'firebase/functions';
import type { CreateMeetupProposalRequest, MeetupRecurrenceFrequency } from '@talkgo/contracts/meetup';
import type { WorkspaceMember } from '../chat/useWorkspaceConversations';
import { callWorkspace } from '../workspace/workspaceApi';
import { MeetupRecurrenceFields } from './MeetupRecurrenceFields';
import styles from './MeetupProposalDialog.module.scss';

function localDateTime(date: Date): string {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

function isoFromLocal(value: string): string | null {
  return value ? new Date(value).toISOString() : null;
}

export function MeetupProposalDialog({ auth, functions, workspaceId, sourceMessageId, sourceContent, viewerId, members, onClose, onCreated }: {
  auth: Auth;
  functions: Functions;
  workspaceId: string;
  sourceMessageId: string;
  sourceContent: string;
  viewerId: string;
  members: WorkspaceMember[];
  onClose: () => void;
  onCreated: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const initialDeadline = new Date(Date.now() + 24 * 60 * 60 * 1000);
  const [title, setTitle] = useState('');
  const [startsAt, setStartsAt] = useState('');
  const [endsAt, setEndsAt] = useState('');
  const [location, setLocation] = useState('');
  const [description, setDescription] = useState('');
  const [responseDeadlineAt, setResponseDeadlineAt] = useState(localDateTime(initialDeadline));
  const [attendeeIds, setAttendeeIds] = useState<string[]>([viewerId]);
  const [recurrenceEnabled, setRecurrenceEnabled] = useState(false);
  const [recurrenceFrequency, setRecurrenceFrequency] = useState<MeetupRecurrenceFrequency>('WEEKLY');
  const [recurrenceWeekdays, setRecurrenceWeekdays] = useState<number[]>([]);
  const [recurrenceEndMode, setRecurrenceEndMode] = useState<'count' | 'until'>('count');
  const [recurrenceUntil, setRecurrenceUntil] = useState('');
  const [recurrenceCount, setRecurrenceCount] = useState('8');
  const [skipHolidays, setSkipHolidays] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const sortedMembers = [...members].sort((a, b) => a.displayName.localeCompare(b.displayName, 'ko'));

  useEffect(() => {
    const dialog = dialogRef.current;
    dialog?.showModal();
    titleRef.current?.focus();
    return () => { if (dialog?.open) dialog.close(); };
  }, []);

  function toggleAttendee(uid: string) {
    setAttendeeIds((current) => current.includes(uid) ? current.filter((id) => id !== uid) : [...current, uid]);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    setError('');
    if (Boolean(startsAt) !== Boolean(endsAt)) { setError('시작과 종료 시각은 함께 입력하거나 둘 다 미정으로 두어 주세요.'); return; }
    if (recurrenceEnabled && (!startsAt || !endsAt)) { setError('반복 모임에는 첫 일정의 시작과 종료 시각이 필요합니다.'); return; }
    if (!attendeeIds.length) { setError('참석자를 한 명 이상 선택해 주세요.'); return; }
    const deadline = new Date(responseDeadlineAt);
    if (!Number.isFinite(deadline.getTime()) || deadline.getTime() <= Date.now()) { setError('응답 기한은 현재보다 이후로 설정해 주세요.'); return; }
    setPending(true);
    try {
      const input: CreateMeetupProposalRequest = {
        workspaceId,
        title: title.trim(),
        attendeeIds,
        startsAt: isoFromLocal(startsAt),
        endsAt: isoFromLocal(endsAt),
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Seoul',
        location: location.trim() || null,
        description: description.trim() || null,
        responseDeadlineAt: deadline.toISOString(),
        recurrence: recurrenceEnabled ? {
          frequency: recurrenceFrequency,
          weekdays: [...new Set([...recurrenceWeekdays, new Date(startsAt).getDay()])].sort(),
          until: recurrenceEndMode === 'until' ? isoFromLocal(recurrenceUntil) : null,
          count: recurrenceEndMode === 'count' ? Number(recurrenceCount) : null,
          skipHolidays,
        } : null,
        sourceMessageId,
      };
      await callWorkspace(auth, functions, 'createMeetupProposal', { ...input });
      onCreated();
    } catch (cause) {
      const code = cause && typeof cause === 'object' && 'code' in cause ? String(cause.code) : '';
      setError(code === 'functions/permission-denied' ? '참석자 또는 원본 대화에 접근할 권한이 없습니다.'
        : code === 'functions/invalid-argument' ? '입력한 제안 정보를 다시 확인해 주세요.'
          : '제안을 저장하지 못했습니다. 연결을 확인하고 다시 시도해 주세요.');
    } finally { setPending(false); }
  }

  return <dialog ref={dialogRef} className={styles.dialog} aria-labelledby="meetup-proposal-title" onCancel={(event) => { if (pending) event.preventDefault(); else onClose(); }} onClick={(event) => { if (event.target === event.currentTarget && !pending) onClose(); }}>
    <header className={styles.header}><div><p className={styles.eyebrow}>CHAT TO MEETUP</p><h2 id="meetup-proposal-title">모임 일정 제안</h2></div><button type="button" className={styles.close} aria-label="닫기" disabled={pending} onClick={onClose}>×</button></header>
    <div className={styles.source}><strong>원본 메시지</strong><p>{sourceContent}</p><small>원문은 복사되지 않으며, 참석자 권한이 확인된 멤버에게만 제안이 표시됩니다.</small></div>
    <form onSubmit={(event) => void submit(event)}>
      <div className={styles.form}>
        <label className={styles.field}><span>모임 이름</span><input ref={titleRef} value={title} onChange={(event) => setTitle(event.target.value)} minLength={2} maxLength={120} required placeholder="예: 주말 보드게임" /></label>
        <fieldset className={styles.attendees}><legend>참석자</legend><div className={styles.memberList}>{sortedMembers.map((member) => <label key={member.uid}><input type="checkbox" checked={attendeeIds.includes(member.uid)} onChange={() => toggleAttendee(member.uid)} /><span>{member.displayName}{member.uid === viewerId ? ' (나)' : ''}</span></label>)}</div><small>제안자는 자동으로 참석자에 포함됩니다.</small></fieldset>
        <div className={styles.field}><span>일정</span><div className={styles.timeFields}><label><span className={styles.srOnly}>시작 시각</span><input type="datetime-local" value={startsAt} onChange={(event) => setStartsAt(event.target.value)} aria-label="시작 시각" /></label><label><span className={styles.srOnly}>종료 시각</span><input type="datetime-local" value={endsAt} onChange={(event) => setEndsAt(event.target.value)} aria-label="종료 시각" /></label><small>모르는 일정은 비워둘 수 있습니다. 둘 다 입력하거나 둘 다 비워 주세요.</small></div></div>
        <MeetupRecurrenceFields startLocal={startsAt} enabled={recurrenceEnabled} onEnabledChange={setRecurrenceEnabled} frequency={recurrenceFrequency} onFrequencyChange={setRecurrenceFrequency} selectedWeekdays={recurrenceWeekdays} onWeekdaysChange={setRecurrenceWeekdays} endMode={recurrenceEndMode} onEndModeChange={setRecurrenceEndMode} untilLocal={recurrenceUntil} onUntilChange={setRecurrenceUntil} count={recurrenceCount} onCountChange={setRecurrenceCount} skipHolidays={skipHolidays} onSkipHolidaysChange={setSkipHolidays} />
        <label className={styles.field}><span>장소</span><input value={location} onChange={(event) => setLocation(event.target.value)} maxLength={240} placeholder="미정이면 비워 두세요" /></label>
        <label className={`${styles.field} ${styles.description}`}><span>설명</span><textarea value={description} onChange={(event) => setDescription(event.target.value)} maxLength={2000} rows={3} placeholder="모임에 필요한 내용을 적어 주세요" /></label>
        <label className={styles.field}><span>응답 기한</span><input type="datetime-local" value={responseDeadlineAt} onChange={(event) => setResponseDeadlineAt(event.target.value)} required /></label>
        {error && <p className={styles.error} role="alert">{error}</p>}
      </div>
      <footer className={styles.actions}><button type="button" disabled={pending} onClick={onClose}>취소</button><button type="submit" disabled={pending}>{pending ? '저장 중…' : '제안 보내기'}</button></footer>
    </form>
  </dialog>;
}
