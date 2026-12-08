import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { Auth } from 'firebase/auth';
import type { Functions } from 'firebase/functions';
import type { WorkspaceMember } from '../chat/useWorkspaceConversations';
import { callWorkspace } from '../workspace/workspaceApi';
import type { ActionCandidate } from './documentCandidateTypes';
import styles from './DocumentCandidateReviewDialog.module.scss';

function localDateTime(value: string | null): string {
  if (!value) return '';
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16) : '';
}
function utcIso(value: string): string | null { const date = new Date(value); return Number.isFinite(date.getTime()) ? date.toISOString() : null; }

export function DocumentCandidateReviewDialog({ auth, functions, candidate, workspaceId, viewerId, members, onClose, onCreated }: {
  auth: Auth; functions: Functions; candidate: ActionCandidate; workspaceId: string; viewerId: string; members: WorkspaceMember[];
  onClose: () => void; onCreated: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [title, setTitle] = useState(candidate.title);
  const [description, setDescription] = useState(candidate.description ?? '');
  const [assigneeId, setAssigneeId] = useState(candidate.assigneeId ?? '');
  const [dueAt, setDueAt] = useState(localDateTime(candidate.dueAt));
  const [startsAt, setStartsAt] = useState(localDateTime(candidate.startsAt));
  const [endsAt, setEndsAt] = useState(localDateTime(candidate.endsAt));
  const [location, setLocation] = useState(candidate.location ?? '');
  const [attendeeIds, setAttendeeIds] = useState<string[]>(candidate.attendeeIds.length ? candidate.attendeeIds : [viewerId]);
  const [reviewDays, setReviewDays] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => { const dialog = dialogRef.current; dialog?.showModal(); return () => { if (dialog?.open) dialog.close(); }; }, []);
  const sortedMembers = [...members].sort((a, b) => a.displayName.localeCompare(b.displayName, 'ko'));

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (pending) return;
    setError('');
    if (title.trim().length < 2) { setError('제목은 2자 이상 입력해 주세요.'); return; }
    setPending(true);
    try {
      if (candidate.kind === 'task') {
        const deadline = utcIso(dueAt);
        if (!deadline || Date.parse(deadline) <= Date.now()) throw new Error('미래의 마감 날짜와 시간을 선택해 주세요.');
        if (!assigneeId) throw new Error('담당자를 워크스페이스 멤버 중에서 선택해 주세요.');
        await callWorkspace(auth, functions, 'createTask', { workspaceId, sourceDocumentId: candidate.documentId, title: title.trim(), description: description.trim() || null, requesterId: viewerId, assigneeId, dueDate: deadline, reviewRequired: Boolean(reviewDays), reviewWorkingDays: reviewDays ? Number(reviewDays) : null });
      } else {
        const start = startsAt ? utcIso(startsAt) : null; const end = endsAt ? utcIso(endsAt) : null;
        if (!start || !end) throw new Error('회의 생성에는 시작과 종료 시각이 필요합니다.');
        if (start && Date.parse(start) <= Date.now() || end && start && Date.parse(end) <= Date.parse(start)) throw new Error('회의 시작·종료 시각을 확인해 주세요.');
        if (!attendeeIds.length) throw new Error('참석자를 한 명 이상 선택해 주세요.');
        await callWorkspace(auth, functions, 'createMeeting', { workspaceId, title: title.trim(), startsAt: start, endsAt: end, attendeeIds, location: location.trim() || null, description: description.trim() || null });
      }
      onCreated();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '저장하지 못했습니다. 권한과 입력값을 확인해 주세요.');
    } finally { setPending(false); }
  }

  return <dialog ref={dialogRef} className={styles.dialog} aria-labelledby="candidate-review-title" onCancel={(event) => { event.preventDefault(); if (!pending) onClose(); }} onClick={(event) => { if (!pending && event.target === event.currentTarget) onClose(); }}>
    <form onSubmit={(event) => void submit(event)}><header><div><small>{candidate.kind === 'task' ? '업무 후보 검토' : '회의 후보 검토'}</small><h2 id="candidate-review-title">내용을 확인하고 저장</h2></div><button type="button" aria-label="닫기" disabled={pending} onClick={onClose}>×</button></header>
      <div className={styles.body}><label>제목<input required minLength={2} maxLength={120} value={title} onChange={(event) => setTitle(event.target.value)} /></label>
        <label>설명<textarea rows={3} maxLength={2000} value={description} onChange={(event) => setDescription(event.target.value)} placeholder="선택 사항" /></label>
        {candidate.kind === 'task' ? <><label>담당자<select required value={assigneeId} onChange={(event) => setAssigneeId(event.target.value)}><option value="">담당자 선택</option>{sortedMembers.map((member) => <option key={member.uid} value={member.uid}>{member.displayName}{member.uid === viewerId ? ' (나)' : ''}</option>)}</select></label>
          <label>마감 날짜·시간<input required type="datetime-local" value={dueAt} onChange={(event) => setDueAt(event.target.value)} /></label>
          <label>완료 후 검수<select value={reviewDays} onChange={(event) => setReviewDays(event.target.value)}><option value="">선택 안 함</option>{[1, 2, 3, 5, 10].map((days) => <option key={days} value={days}>{days}근무일</option>)}</select></label>
        </> : <><div className={styles.row}><label>시작<input required type="datetime-local" value={startsAt} onChange={(event) => setStartsAt(event.target.value)} /></label><label>종료<input required type="datetime-local" value={endsAt} onChange={(event) => setEndsAt(event.target.value)} /></label></div>
          <label>장소<input maxLength={240} value={location} onChange={(event) => setLocation(event.target.value)} placeholder="미정" /></label>
          <fieldset><legend>참석자</legend>{sortedMembers.map((member) => <label key={member.uid}><input type="checkbox" checked={attendeeIds.includes(member.uid)} onChange={(event) => setAttendeeIds((current) => event.target.checked ? [...new Set([...current, member.uid])] : current.filter((id) => id !== member.uid))} />{member.displayName}{member.uid === viewerId ? ' (나)' : ''}</label>)}</fieldset>
        </>}
        <p className={styles.confidence}>AI 신뢰도 {Math.round(candidate.confidence * 100)}% · 누락되거나 불확실한 값은 직접 선택해 주세요.</p>
        {error && <p className={styles.error} role="alert">{error}</p>}
      </div><footer><button type="button" disabled={pending} onClick={onClose}>취소</button><button type="submit" disabled={pending}>{pending ? '저장 중…' : candidate.kind === 'task' ? '업무 요청' : '회의 등록'}</button></footer>
    </form>
  </dialog>;
}
