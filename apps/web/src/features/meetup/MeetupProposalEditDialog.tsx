import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { Auth } from 'firebase/auth';
import type { Functions } from 'firebase/functions';
import type { Timestamp } from 'firebase/firestore';
import type { MeetupProposalWithVote, MeetupRecurrenceFrequency } from '@talkgo/contracts/meetup';
import type { WorkspaceMember } from '../chat/useWorkspaceConversations';
import { callWorkspace } from '../workspace/workspaceApi';
import { MeetupRecurrenceFields } from './MeetupRecurrenceFields';
import styles from './MeetupProposalDialog.module.scss';

function localDateTime(value: Timestamp | null | undefined): string {
  if (!value) return '';
  const date = value.toDate();
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

export function MeetupProposalEditDialog({ auth, functions, workspaceId, viewerId, members, proposal, initialLocation, onClose, onUpdated }: {
  auth: Auth; functions: Functions; workspaceId: string; viewerId: string; members: WorkspaceMember[];
  proposal: MeetupProposalWithVote<Timestamp>; initialLocation?: string; onClose: () => void; onUpdated: (message: string) => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [title, setTitle] = useState(proposal.title);
  const [attendeeIds, setAttendeeIds] = useState(proposal.eligibleMemberIds);
  const [startsAt, setStartsAt] = useState(localDateTime(proposal.startsAt));
  const [endsAt, setEndsAt] = useState(localDateTime(proposal.endsAt));
  const [location, setLocation] = useState(initialLocation ?? proposal.location ?? '');
  const [description, setDescription] = useState(proposal.description ?? '');
  const [responseDeadlineAt, setResponseDeadlineAt] = useState(localDateTime(proposal.responseDeadlineAt));
  const [recurrenceEnabled, setRecurrenceEnabled] = useState(Boolean(proposal.recurrence));
  const [recurrenceFrequency, setRecurrenceFrequency] = useState<MeetupRecurrenceFrequency>(proposal.recurrence?.frequency ?? 'WEEKLY');
  const [recurrenceWeekdays, setRecurrenceWeekdays] = useState<number[]>(proposal.recurrence?.weekdays ?? []);
  const [recurrenceEndMode, setRecurrenceEndMode] = useState<'count' | 'until'>(proposal.recurrence?.count !== null && proposal.recurrence?.count !== undefined ? 'count' : 'until');
  const [recurrenceUntil, setRecurrenceUntil] = useState(localDateTime(proposal.recurrence?.until));
  const [recurrenceCount, setRecurrenceCount] = useState(String(proposal.recurrence?.count ?? 8));
  const [skipHolidays, setSkipHolidays] = useState(proposal.recurrence?.skipHolidays ?? false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const dialog = dialogRef.current;
    dialog?.showModal();
    return () => { if (dialog?.open) dialog.close(); };
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    if (Boolean(startsAt) !== Boolean(endsAt)) { setError('시작과 종료 시각은 함께 입력하거나 둘 다 미정으로 두어 주세요.'); return; }
    if (recurrenceEnabled && (!startsAt || !endsAt)) { setError('반복 모임에는 첫 일정의 시작과 종료 시각이 필요합니다.'); return; }
    if (!attendeeIds.length) { setError('참석자를 한 명 이상 선택해 주세요.'); return; }
    setPending(true); setError('');
    try {
      const result = await callWorkspace<{ status: 'OPEN' | 'EXPIRED'; changed: boolean }>(auth, functions, 'updateMeetupProposal', {
        workspaceId, proposalId: proposal.id, title: title.trim(), attendeeIds,
        startsAt: startsAt ? new Date(startsAt).toISOString() : null,
        endsAt: endsAt ? new Date(endsAt).toISOString() : null,
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Seoul',
        location: location.trim() || null, description: description.trim() || null,
        responseDeadlineAt: new Date(responseDeadlineAt).toISOString(),
        recurrence: recurrenceEnabled ? {
          frequency: recurrenceFrequency,
          weekdays: [...new Set([...recurrenceWeekdays, new Date(startsAt).getDay()])].sort(),
          until: recurrenceEndMode === 'until' ? (recurrenceUntil ? new Date(recurrenceUntil).toISOString() : null) : null,
          count: recurrenceEndMode === 'count' ? Number(recurrenceCount) : null,
          skipHolidays,
        } : null,
      });
      onUpdated(result.status === 'EXPIRED' ? '응답 기한이 지나 제안을 마감 상태로 바꿨습니다.' : result.changed ? '제안을 수정했고 이전 응답을 초기화해 다시 투표를 요청했습니다.' : '변경된 내용이 없습니다.');
    } catch (cause) {
      const code = cause && typeof cause === 'object' && 'code' in cause ? String(cause.code) : '';
      setError(code === 'functions/permission-denied' ? '제안자만 내용을 수정할 수 있습니다.'
        : code === 'functions/failed-precondition' ? '이미 마감됐거나 응답 중이 아닌 제안입니다. 목록을 새로고침해 주세요.'
          : code === 'functions/invalid-argument' ? '입력한 내용과 날짜를 다시 확인해 주세요.'
            : '수정 내용을 저장하지 못했습니다. 연결을 확인하고 다시 시도해 주세요.');
    } finally { setPending(false); }
  }

  const toggleAttendee = (uid: string) => setAttendeeIds((current) => current.includes(uid) ? current.filter((id) => id !== uid) : [...current, uid]);
  return <dialog ref={dialogRef} className={styles.dialog} aria-labelledby="meetup-edit-title" onCancel={(event) => { if (pending) event.preventDefault(); else onClose(); }} onClick={(event) => { if (event.target === event.currentTarget && !pending) onClose(); }}>
    <header className={styles.header}><div><p className={styles.eyebrow}>EDIT MEETUP</p><h2 id="meetup-edit-title">모임 제안 수정</h2></div><button type="button" className={styles.close} aria-label="닫기" disabled={pending} onClick={onClose}>×</button></header>
    <form onSubmit={(event) => void submit(event)}><div className={styles.form}>
      <label className={styles.field}><span>모임 이름</span><input value={title} onChange={(event) => setTitle(event.target.value)} minLength={2} maxLength={120} required /></label>
      <fieldset className={styles.attendees}><legend>참석자</legend><div className={styles.memberList}>{members.map((member) => <label key={member.uid}><input type="checkbox" checked={attendeeIds.includes(member.uid)} onChange={() => toggleAttendee(member.uid)} /><span>{member.displayName}{member.uid === viewerId ? ' (나)' : ''}</span></label>)}</div><small>수정 후 이전 투표는 초기화되며, 새 버전에서 다시 응답해야 합니다.</small></fieldset>
      <div className={styles.field}><span>일정</span><div className={styles.timeFields}><label><span className={styles.srOnly}>시작 시각</span><input type="datetime-local" value={startsAt} onChange={(event) => setStartsAt(event.target.value)} aria-label="시작 시각" /></label><label><span className={styles.srOnly}>종료 시각</span><input type="datetime-local" value={endsAt} onChange={(event) => setEndsAt(event.target.value)} aria-label="종료 시각" /></label><small>둘 다 입력하거나 둘 다 비워 주세요.</small></div></div>
      <MeetupRecurrenceFields startLocal={startsAt} enabled={recurrenceEnabled} onEnabledChange={setRecurrenceEnabled} frequency={recurrenceFrequency} onFrequencyChange={setRecurrenceFrequency} selectedWeekdays={recurrenceWeekdays} onWeekdaysChange={setRecurrenceWeekdays} endMode={recurrenceEndMode} onEndModeChange={setRecurrenceEndMode} untilLocal={recurrenceUntil} onUntilChange={setRecurrenceUntil} count={recurrenceCount} onCountChange={setRecurrenceCount} skipHolidays={skipHolidays} onSkipHolidaysChange={setSkipHolidays} />
      <label className={styles.field}><span>장소</span><input value={location} onChange={(event) => setLocation(event.target.value)} maxLength={240} placeholder="미정이면 비워 두세요" /></label>
      <label className={`${styles.field} ${styles.description}`}><span>설명</span><textarea value={description} onChange={(event) => setDescription(event.target.value)} maxLength={2000} rows={3} /></label>
      <label className={styles.field}><span>응답 기한</span><input type="datetime-local" value={responseDeadlineAt} onChange={(event) => setResponseDeadlineAt(event.target.value)} required /></label>
      {error && <p className={styles.error} role="alert">{error}</p>}
    </div><footer className={styles.actions}><button type="button" disabled={pending} onClick={onClose}>취소</button><button type="submit" disabled={pending}>{pending ? '저장 중…' : '수정하고 재투표 요청'}</button></footer></form>
  </dialog>;
}
