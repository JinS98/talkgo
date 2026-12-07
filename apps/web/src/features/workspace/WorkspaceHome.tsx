import { useCallback, useEffect, useState } from 'react';
import type { Auth } from 'firebase/auth';
import type { Functions } from 'firebase/functions';
import type { Timestamp } from 'firebase/firestore';
import type { MeetupEventWithAttendance, MeetupExternalVoteLink, MeetupOccurrenceAttendance, MeetupPlaceRecommendationResult, MeetupProposalWithVote, MeetupRecurrenceRule, MeetupVoteChoice } from '@talkgo/contracts/meetup';
import type { TaskStatus } from '@talkgo/contracts/task';
import type { WorkspaceTaskState } from '../tasks/useWorkspaceTasks';
import { MeetupProposalEditDialog } from '../meetup/MeetupProposalEditDialog';
import { MeetupOriginSettings } from '../meetup/MeetupOriginSettings';
import { callWorkspace } from './workspaceApi';
import styles from './WorkspaceHome.module.scss';

const statusLabels: Record<TaskStatus, string> = {
  REQUESTED: '요청 대기', ACCEPTED: '수락', IN_PROGRESS: '진행 중', REVIEW_PENDING: '검수 대기',
  REWORK: '재작업', DECLINED: '거절', DONE: '완료',
};

function dueText(value: Timestamp): string {
  return new Intl.DateTimeFormat('ko-KR', { month: 'long', day: 'numeric' }).format(value.toDate());
}

function recurrenceText(rule: MeetupRecurrenceRule<Timestamp>, zone: string): string {
  const frequency = rule.frequency === 'WEEKLY' ? '매주' : rule.frequency === 'BIWEEKLY' ? '격주' : '매월';
  const weekdayLabels = ['일', '월', '화', '수', '목', '금', '토'];
  const days = [...rule.weekdays].sort((a, b) => a - b).map((day) => weekdayLabels[day]).join('·');
  const end = rule.count !== null ? `${rule.count}회` : rule.until ? `${new Intl.DateTimeFormat('ko-KR', { timeZone: zone, month: 'numeric', day: 'numeric' }).format(rule.until.toDate())}까지` : '';
  return `${frequency} · ${days}요일 · ${end}${rule.skipHolidays ? ' · 공휴일 제외' : ''}`;
}

export function WorkHome({ name, viewerId, taskState, onOpenBoard, onOpenCalendar, onOpenChat, onOpenTask }: {
  name: string; viewerId: string; taskState: WorkspaceTaskState;
  onOpenBoard: () => void; onOpenCalendar: () => void; onOpenChat: () => void; onOpenTask: (taskId: string) => void;
}) {
  const { tasks, loading, error, retry } = taskState;
  const requested = tasks.filter((task) => task.status === 'REQUESTED').length;
  const active = tasks.filter((task) => !['REQUESTED', 'DONE', 'DECLINED'].includes(task.status)).length;
  const mine = tasks.filter((task) => task.assigneeId === viewerId && task.status !== 'DONE' && task.status !== 'DECLINED').length;
  const recent = tasks.filter((task) => task.status !== 'DONE' && task.status !== 'DECLINED').slice(0, 5);

  return <section className={styles.home} aria-labelledby="home-title">
    <div className={styles.heading}><p className={styles.eyebrow}>{name}</p><h1 id="home-title">업무 홈</h1><p>요청과 진행 중인 업무를 확인하세요.</p></div>
    <div className={styles.actions}><button type="button" className={styles.primaryAction} onClick={onOpenBoard}>업무 보드 열기</button><button type="button" onClick={onOpenCalendar}>캘린더 보기</button><button type="button" onClick={onOpenChat}>채팅으로 이동</button></div>
    {error ? <div className={styles.error} role="alert"><span>{error}</span>{retry && <button type="button" onClick={retry}>다시 시도</button>}</div> : null}
    <div className={styles.summary} aria-label="업무 현황">
      <div><span>요청 대기</span><strong>{loading ? '—' : requested}</strong></div>
      <div><span>수락·진행</span><strong>{loading ? '—' : active}</strong></div>
      <div><span>내 담당 업무</span><strong>{loading ? '—' : mine}</strong></div>
    </div>
    <section className={styles.panel} aria-labelledby="upcoming-title"><div className={styles.panelHeading}><h2 id="upcoming-title">진행할 업무</h2><button type="button" onClick={onOpenBoard}>전체 보기</button></div>
      {loading ? <p className={styles.empty} role="status">업무를 불러오는 중입니다…</p> : error ? <p className={styles.empty}>업무 목록을 확인할 수 없습니다.</p> : recent.length === 0 ? <p className={styles.empty}>진행할 업무가 없습니다. 채팅에서 새 업무를 요청할 수 있습니다.</p> :
        <ul className={styles.taskList}>{recent.map((task) => <li key={task.id}><button type="button" onClick={() => onOpenTask(task.id)}><span className={styles.taskTitle}>{task.title}</span><span className={styles.taskMeta}>{statusLabels[task.status]} · 마감 {dueText(task.dueDate)}</span></button></li>)}</ul>}
    </section>
  </section>;
}

export function MeetupHome({ name, memberCount, channelCount, onOpenProposals, onOpenChat }: {
  name: string; memberCount: number; channelCount: number; onOpenProposals: () => void; onOpenChat: () => void;
}) {
  return <section className={styles.home} aria-labelledby="home-title">
    <div className={styles.heading}><p className={styles.eyebrow}>{name}</p><h1 id="home-title">모임 홈</h1><p>멤버와 대화를 확인하고 모임 제안으로 이동하세요.</p></div>
    <div className={styles.actions}><button type="button" className={styles.primaryAction} onClick={onOpenProposals}>모임 제안 목록</button><button type="button" onClick={onOpenChat}>채팅으로 이동</button></div>
    <div className={styles.summary} aria-label="모임 공간 현황"><div><span>멤버</span><strong>{memberCount}</strong></div><div><span>채널</span><strong>{channelCount}</strong></div></div>
    <section className={styles.panel} aria-labelledby="proposal-preview-title"><div className={styles.panelHeading}><h2 id="proposal-preview-title">모임 제안</h2><button type="button" onClick={onOpenProposals}>목록 보기</button></div><p className={styles.empty}>모임 제안 기능을 준비 중입니다. 현재는 채팅과 멤버 대화를 이용할 수 있습니다.</p></section>
  </section>;
}

export function MeetupProposalsPanel({ auth, functions, workspaceId, viewerId, members, onOpenChat }: { auth: Auth; functions: Functions; workspaceId: string; viewerId: string; members: import('../chat/useWorkspaceConversations').WorkspaceMember[]; onOpenChat: () => void }) {
  const [proposals, setProposals] = useState<MeetupProposalWithVote<Timestamp>[]>([]);
  const [events, setEvents] = useState<MeetupEventWithAttendance<Timestamp>[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [pendingId, setPendingId] = useState('');
  const [attendancePendingId, setAttendancePendingId] = useState('');
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState('');
  const [editing, setEditing] = useState<MeetupProposalWithVote<Timestamp> | null>(null);
  const [editingLocation, setEditingLocation] = useState<string | undefined>();
  const [recommendationPendingId, setRecommendationPendingId] = useState('');
  const [recommendations, setRecommendations] = useState<Record<string, MeetupPlaceRecommendationResult>>({});
  const [voteLinkPendingId, setVoteLinkPendingId] = useState('');
  const [voteLinkLists, setVoteLinkLists] = useState<Record<string, MeetupExternalVoteLink<Timestamp>[]>>({});
  const [openVoteLinkProposalIds, setOpenVoteLinkProposalIds] = useState<Set<string>>(() => new Set());
  const [newVoteLinks, setNewVoteLinks] = useState<Record<string, { id: string; url: string; expiresAt: string }>>({});
  const load = useCallback(async () => {
    setError(''); setLoading(true);
    try {
      const [proposalResult, eventResult] = await Promise.all([
        callWorkspace<{ proposals: MeetupProposalWithVote<Timestamp>[] }>(auth, functions, 'listMeetupProposals', { workspaceId }),
        callWorkspace<{ events: MeetupEventWithAttendance<Timestamp>[] }>(auth, functions, 'listMeetupEvents', { workspaceId }),
      ]);
      setProposals(proposalResult.proposals);
      setEvents(eventResult.events);
    } catch { setError('모임 제안을 불러오지 못했습니다. 연결과 멤버 권한을 확인해 주세요.'); }
    finally { setLoading(false); }
  }, [auth, functions, workspaceId]);
  useEffect(() => { void load(); }, [load]);

  async function respond(proposal: MeetupProposalWithVote<Timestamp>, choice: MeetupVoteChoice) {
    if (pendingId) return;
    setPendingId(proposal.id); setError(''); setNotice('');
    try {
      const result = await callWorkspace<{ confirmed: boolean; scheduleRequired: boolean }>(auth, functions, 'respondMeetupProposal', {
        workspaceId, proposalId: proposal.id, proposalVersion: proposal.version, choice,
        ...(choice === 'CHANGE_REQUEST' && reasons[proposal.id]?.trim() ? { reason: reasons[proposal.id].trim() } : {}),
      });
      setNotice(result.confirmed ? '모든 참석자가 찬성해 모임을 확정했습니다.' : result.scheduleRequired ? '전원 찬성입니다. 날짜와 시간이 정해지면 일정으로 확정할 수 있습니다.' : '응답을 저장했습니다.');
      await load();
    } catch (cause) {
      const code = cause && typeof cause === 'object' && 'code' in cause ? String(cause.code) : '';
      setError(code === 'functions/permission-denied' ? '이 제안의 참석 대상만 응답할 수 있습니다.'
        : code === 'functions/failed-precondition' ? '제안이 바뀌었거나 응답이 마감됐습니다. 목록을 새로고침해 주세요.'
          : '응답을 저장하지 못했습니다. 다시 시도해 주세요.');
    } finally { setPendingId(''); }
  }

  async function cancel(proposal: MeetupProposalWithVote<Timestamp>) {
    if (pendingId || !window.confirm(proposal.status === 'CONFIRMED' ? '확정된 일정을 취소할까요? 참석자에게 취소 상태가 표시됩니다.' : '이 모임 제안을 취소할까요?')) return;
    setPendingId(proposal.id); setError(''); setNotice('');
    try {
      await callWorkspace(auth, functions, 'cancelMeetupProposal', { workspaceId, proposalId: proposal.id });
      setNotice(proposal.status === 'CONFIRMED' ? '확정된 모임을 취소했고 이력을 남겼습니다.' : '모임 제안을 취소했습니다.');
      await load();
    } catch (cause) {
      const code = cause && typeof cause === 'object' && 'code' in cause ? String(cause.code) : '';
      setError(code === 'functions/permission-denied' ? '제안자만 이 모임을 취소할 수 있습니다.' : '모임을 취소하지 못했습니다. 목록을 새로고침한 뒤 다시 시도해 주세요.');
    } finally { setPendingId(''); }
  }

  async function respondToOccurrence(event: MeetupEventWithAttendance<Timestamp>, attendance: MeetupOccurrenceAttendance) {
    if (attendancePendingId) return;
    setAttendancePendingId(event.id); setError(''); setNotice('');
    try {
      await callWorkspace(auth, functions, 'respondMeetupEvent', { workspaceId, eventId: event.id, attendance });
      setNotice(attendance === 'ATTENDING' ? '이 회차 참석으로 저장했습니다.' : '이 회차 불참으로 저장했습니다.');
      await load();
    } catch (cause) {
      const code = cause && typeof cause === 'object' && 'code' in cause ? String(cause.code) : '';
      setError(code === 'functions/permission-denied' ? '이 회차의 참석 대상만 응답할 수 있습니다.' : '회차 응답을 저장하지 못했습니다. 다시 시도해 주세요.');
    } finally { setAttendancePendingId(''); }
  }

  async function recommendLocations(proposal: MeetupProposalWithVote<Timestamp>) {
    if (recommendationPendingId) return;
    setRecommendationPendingId(proposal.id); setError(''); setNotice('');
    try {
      const result = await callWorkspace<MeetupPlaceRecommendationResult>(auth, functions, 'recommendMeetupLocationsCallable', { workspaceId, proposalId: proposal.id });
      setRecommendations((current) => ({ ...current, [proposal.id]: result }));
    } catch (cause) {
      const code = cause && typeof cause === 'object' && 'code' in cause ? String(cause.code) : '';
      setError(code === 'functions/resource-exhausted' ? '장소 추천 월간 사용 한도에 도달했습니다. 장소를 직접 입력해 주세요.'
        : code === 'functions/failed-precondition' ? '응답 중인 제안에서만 장소를 추천할 수 있습니다.'
          : '장소를 추천받지 못했습니다. 장소를 직접 입력하거나 잠시 후 다시 시도해 주세요.');
    } finally { setRecommendationPendingId(''); }
  }

  async function loadVoteLinks(proposal: MeetupProposalWithVote<Timestamp>) {
    try {
      const result = await callWorkspace<{ links: MeetupExternalVoteLink<Timestamp>[] }>(auth, functions, 'listMeetupVoteLinksCallable', { workspaceId, proposalId: proposal.id });
      setVoteLinkLists((current) => ({ ...current, [proposal.id]: result.links }));
    } catch { setError('외부 투표 링크 현황을 불러오지 못했습니다.'); }
  }

  async function createVoteLink(proposal: MeetupProposalWithVote<Timestamp>) {
    if (voteLinkPendingId) return;
    setVoteLinkPendingId(proposal.id); setError(''); setNotice('');
    try {
      const result = await callWorkspace<{ linkId: string; token: string; expiresAt: string }>(auth, functions, 'createMeetupVoteLink', { workspaceId, proposalId: proposal.id });
      const url = `${window.location.origin}/meetup-vote/${result.token}`;
      setNewVoteLinks((current) => ({ ...current, [proposal.id]: { id: result.linkId, url, expiresAt: result.expiresAt } }));
      setOpenVoteLinkProposalIds((current) => new Set(current).add(proposal.id));
      try { await navigator.clipboard.writeText(url); setNotice('외부 참석 투표 링크를 만들고 복사했습니다. 링크는 3일 이내 또는 응답 마감까지 사용할 수 있습니다.'); }
      catch { setNotice('외부 참석 투표 링크를 만들었습니다. 아래 링크를 복사해 전달해 주세요.'); }
      await loadVoteLinks(proposal);
    } catch { setError('외부 투표 링크를 만들지 못했습니다. 제안 상태와 링크 한도를 확인해 주세요.'); }
    finally { setVoteLinkPendingId(''); }
  }

  async function revokeVoteLink(proposal: MeetupProposalWithVote<Timestamp>, linkId: string) {
    if (voteLinkPendingId) return;
    setVoteLinkPendingId(linkId); setError('');
    try {
      await callWorkspace(auth, functions, 'revokeMeetupVoteLink', { workspaceId, proposalId: proposal.id, linkId });
      setNotice('외부 투표 링크를 철회했습니다.');
      await loadVoteLinks(proposal);
    } catch { setError('투표 링크를 철회하지 못했습니다. 이미 응답했거나 만료된 링크일 수 있습니다.'); }
    finally { setVoteLinkPendingId(''); }
  }

  const timeText = (value: Timestamp | string | null, zone: string) => value
    ? new Intl.DateTimeFormat('ko-KR', { timeZone: zone, dateStyle: 'medium', timeStyle: 'short' }).format(typeof value === 'string' ? new Date(value) : value.toDate()) : '미정';

  return <section className={styles.home} aria-labelledby="proposals-title">
    <div className={styles.heading}><p className={styles.eyebrow}>MEETUP</p><h1 id="proposals-title">모임 제안 목록</h1><p>참여할 모임을 한곳에서 확인하는 화면입니다.</p></div>
    <MeetupOriginSettings auth={auth} functions={functions} />
    {error && <div className={styles.error} role="alert"><span>{error}</span><button type="button" onClick={() => void load()}>다시 시도</button></div>}
    {notice && <p className={styles.proposalNotice} role="status">{notice}</p>}
    <div className={styles.proposalHeading}><h2>참석 요청</h2><button type="button" onClick={() => void load()} disabled={loading}>{loading ? '불러오는 중…' : '새로고침'}</button></div>
    {loading ? <p className={styles.empty} role="status">모임 제안을 불러오는 중입니다…</p> : proposals.length === 0 ? <section className={styles.panel}><p className={styles.empty}>참석 대상으로 지정된 모임 제안이 없습니다. 채팅에서 메시지의 모임 제안 버튼으로 일정을 만들어 보세요.</p><button type="button" className={styles.textAction} onClick={onOpenChat}>채팅으로 이동</button></section> :
      <div className={styles.proposalList}>{proposals.map((proposal) => {
        const unanswered = proposal.eligibleMemberIds.length - proposal.voteCounts.yes - proposal.voteCounts.changeRequest - proposal.voteCounts.decline;
        const deadlinePassed = proposal.responseDeadlineAt.toMillis() <= Date.now();
        const locked = proposal.status !== 'OPEN' || deadlinePassed;
        const expired = proposal.status === 'EXPIRED' || (proposal.status === 'OPEN' && deadlinePassed);
        return <article className={styles.proposalCard} key={proposal.id}>
          <div className={styles.proposalCardHeading}><div><span className={`${styles.proposalStatus} ${proposal.status === 'CONFIRMED' ? styles.confirmed : expired ? styles.expired : proposal.status === 'CANCELLED' ? styles.cancelled : ''}`}>{proposal.status === 'CONFIRMED' ? '확정' : expired ? '마감' : proposal.status === 'OPEN' ? '응답 중' : '취소'}</span><h3>{proposal.title}</h3></div><small>응답 기한 {timeText(proposal.responseDeadlineAt, proposal.timeZone)}</small></div>
          <p className={styles.proposalSchedule}>{timeText(proposal.startsAt, proposal.timeZone)}{proposal.endsAt ? ` – ${timeText(proposal.endsAt, proposal.timeZone)}` : ''} · {proposal.location ?? '장소 미정'}</p>
          {proposal.recurrence && <p className={styles.proposalRecurrence}>반복: {recurrenceText(proposal.recurrence, proposal.timeZone)}</p>}
          {proposal.status === 'OPEN' && <div className={styles.recommendationBlock}>
            <button type="button" className={styles.recommendButton} disabled={Boolean(recommendationPendingId)} onClick={() => void recommendLocations(proposal)}>{recommendationPendingId === proposal.id ? '장소 후보 찾는 중…' : '중간 장소 3곳 추천'}</button>
            {recommendations[proposal.id] && <div className={styles.recommendationResults}>
              {recommendations[proposal.id].reason === 'API_NOT_CONFIGURED' ? <p>지도 API 설정이 없어 추천을 사용할 수 없습니다. 장소를 직접 입력해 주세요.</p>
                : recommendations[proposal.id].reason === 'NO_CONSENTED_ORIGINS' ? <p>출발 지역 제공에 동의한 참석자가 없습니다. 내 출발 정보에서 동의하거나 장소를 직접 입력해 주세요.</p>
                  : recommendations[proposal.id].reason === 'NO_CANDIDATES' ? <p>추천 장소를 찾지 못했습니다. 장소를 직접 입력해 주세요.</p>
                    : <><p>{recommendations[proposal.id].missingOriginCount ? `출발 정보가 없는 참석자 ${recommendations[proposal.id].missingOriginCount}명은 계산에서 제외했습니다.` : '동의한 참석자의 출발 정보를 기준으로 계산했습니다.'}{recommendations[proposal.id].routeFailureCount ? ` 경로 조회가 안 된 참석자·장소 조합 ${recommendations[proposal.id].routeFailureCount}건은 시간 비교에서 제외했습니다.` : ''}</p><ol>{recommendations[proposal.id].suggestions.map((suggestion) => <li key={suggestion.id}><div><strong>{suggestion.name}</strong><span>{suggestion.address} · 평균 예상 {suggestion.averageMinutes}분 · 최장 {suggestion.maximumMinutes}분 · 중심 접근도 {suggestion.poiScore}/100</span><a href={suggestion.placeUrl} target="_blank" rel="noreferrer">Kakao에서 보기</a></div>{proposal.createdById === viewerId && <button type="button" disabled={Boolean(pendingId)} onClick={() => { setEditingLocation(suggestion.address); setEditing(proposal); }}>장소로 수정</button>}</li>)}</ol></>}
            </div>}
          </div>}
          {proposal.description && <p className={styles.proposalDescription}>{proposal.description}</p>}
          <div className={styles.voteSummary} aria-label="투표 현황"><span>찬성 <b>{proposal.voteCounts.yes}</b></span><span>변경 요청 <b>{proposal.voteCounts.changeRequest}</b></span><span>불참 <b>{proposal.voteCounts.decline}</b></span><span>미응답 <b>{unanswered}</b></span><span>총 {proposal.eligibleMemberIds.length}명</span></div>
          <p className={styles.myVote}>내 응답: {proposal.myVote === 'YES' ? '참석 가능' : proposal.myVote === 'CHANGE_REQUEST' ? '일정 변경 요청' : proposal.myVote === 'DECLINE' ? '불참' : '미응답'}</p>
          {proposal.history.length > 0 && <details className={styles.proposalHistory}><summary>변경 이력 {proposal.history.length}건</summary><ul>{proposal.history.map((entry) => <li key={entry.id}>{entry.action === 'UPDATED' ? `내용 수정 · ${entry.changedFields.join(', ')}` : entry.action === 'CANCELLED' ? '모임 취소' : '응답 마감'} · v{entry.fromVersion}{entry.toVersion !== entry.fromVersion ? ` → v${entry.toVersion}` : ''}</li>)}</ul></details>}
          {proposal.createdById === viewerId && <div className={styles.ownerActions}>{proposal.status === 'OPEN' && !deadlinePassed && <button type="button" disabled={Boolean(pendingId)} onClick={() => setEditing(proposal)}>제안 수정</button>}{(proposal.status === 'OPEN' || proposal.status === 'CONFIRMED') && <button type="button" disabled={Boolean(pendingId)} onClick={() => void cancel(proposal)}>{pendingId === proposal.id ? '취소 중…' : proposal.status === 'CONFIRMED' ? '확정 모임 취소' : '제안 취소'}</button>}</div>}
          {proposal.createdById === viewerId && proposal.status === 'OPEN' && !deadlinePassed && <section className={styles.externalVoteLinks} aria-label="외부 참석 투표 링크">
            <div><strong>외부 참석자</strong><small>링크는 이 제안 한 건만 열며 한 번 응답할 수 있습니다.</small></div>
            <button type="button" disabled={Boolean(voteLinkPendingId)} onClick={() => void createVoteLink(proposal)}>{voteLinkPendingId === proposal.id ? '링크 만드는 중…' : '일회용 투표 링크 만들기'}</button>
            <button type="button" className={styles.voteLinkListToggle} onClick={() => {
              const opening = !openVoteLinkProposalIds.has(proposal.id);
              setOpenVoteLinkProposalIds((current) => { const next = new Set(current); if (opening) next.add(proposal.id); else next.delete(proposal.id); return next; });
              if (opening) void loadVoteLinks(proposal);
            }}>{openVoteLinkProposalIds.has(proposal.id) ? '링크 현황 닫기' : '링크 현황 보기'}</button>
            {newVoteLinks[proposal.id] && <div className={styles.newVoteLink}><input aria-label="새 외부 투표 링크" readOnly value={newVoteLinks[proposal.id].url} onFocus={(event) => event.currentTarget.select()} /><button type="button" onClick={() => { if (!navigator.clipboard) { setError('자동 복사를 사용할 수 없습니다. 링크를 선택해 복사해 주세요.'); return; } void navigator.clipboard.writeText(newVoteLinks[proposal.id].url).then(() => setNotice('외부 투표 링크를 복사했습니다.')).catch(() => setError('자동 복사에 실패했습니다. 링크를 선택해 복사해 주세요.')); }}>복사</button><small>기한 {timeText(newVoteLinks[proposal.id].expiresAt, proposal.timeZone)}</small></div>}
            {openVoteLinkProposalIds.has(proposal.id) && <ul className={styles.voteLinkList}>{(voteLinkLists[proposal.id] ?? []).length === 0 ? <li>아직 만든 링크가 없습니다.</li> : voteLinkLists[proposal.id].map((link) => <li key={link.id}><span>{link.status === 'ACTIVE' ? '응답 대기' : link.status === 'USED' ? `응답 완료 · ${link.choice === 'YES' ? '참석 가능' : link.choice === 'CHANGE_REQUEST' ? '일정 조정 필요' : '참석 어려움'}` : link.status === 'REVOKED' ? '철회됨' : '만료됨'}</span><time>{timeText(link.expiresAt, proposal.timeZone)}까지</time>{link.status === 'ACTIVE' && <button type="button" disabled={Boolean(voteLinkPendingId)} onClick={() => void revokeVoteLink(proposal, link.id)}>{voteLinkPendingId === link.id ? '철회 중…' : '철회'}</button>}</li>)}</ul>}
            <p className={styles.externalVoteNote}>외부 응답은 참석자 멤버십이나 내부 전원 동의 표결을 대신하지 않고 별도 기록됩니다.</p>
          </section>}
          {expired ? <p className={styles.myVote}>응답 기한이 지났습니다. 새 일정을 원하면 제안자에게 다시 제안해 달라고 요청하세요.</p> : !locked && <><label className={styles.reasonField}>일정 변경 의견 <input value={reasons[proposal.id] ?? ''} onChange={(event) => setReasons((current) => ({ ...current, [proposal.id]: event.target.value }))} maxLength={500} placeholder="선택 입력" /></label><div className={styles.voteActions}><button type="button" disabled={Boolean(pendingId)} onClick={() => void respond(proposal, 'YES')}>{pendingId === proposal.id ? '저장 중…' : '참석 가능'}</button><button type="button" disabled={Boolean(pendingId)} onClick={() => void respond(proposal, 'CHANGE_REQUEST')}>일정 변경 요청</button><button type="button" disabled={Boolean(pendingId)} onClick={() => void respond(proposal, 'DECLINE')}>불참</button></div></>}
        </article>;
      })}</div>}
    <section className={styles.occurrenceSection} aria-labelledby="occurrences-title">
      <div className={styles.proposalHeading}><h2 id="occurrences-title">확정된 회차</h2><span className={styles.pending}>회차마다 따로 응답</span></div>
      {loading ? <p className={styles.empty} role="status">확정 일정을 불러오는 중입니다…</p> : events.filter((event) => event.status === 'CONFIRMED' && event.startsAt.toMillis() >= Date.now()).slice(0, 50).length === 0
        ? <section className={styles.panel}><p className={styles.empty}>앞으로 예정된 확정 회차가 없습니다.</p></section>
        : <div className={styles.proposalList}>{events.filter((event) => event.status === 'CONFIRMED' && event.startsAt.toMillis() >= Date.now()).slice(0, 50).map((event) => <article className={styles.proposalCard} key={event.id}>
          <div className={styles.proposalCardHeading}><div><span className={`${styles.proposalStatus} ${styles.confirmed}`}>{event.seriesId ? `반복 ${event.occurrenceNumber ?? ''}회차` : '확정'}</span><h3>{event.title}</h3></div><small>{timeText(event.startsAt, event.timeZone)}</small></div>
          <p className={styles.proposalSchedule}>{timeText(event.startsAt, event.timeZone)} – {timeText(event.endsAt, event.timeZone)} · {event.location ?? '장소 미정'}</p>
          <p className={styles.myVote}>이 회차 응답: {event.myAttendance === 'ATTENDING' ? '참석' : event.myAttendance === 'NOT_ATTENDING' ? '불참' : '미응답'} <span>· 시리즈 투표와 별도로 저장됩니다.</span></p>
          <div className={styles.voteActions}><button type="button" disabled={Boolean(attendancePendingId)} onClick={() => void respondToOccurrence(event, 'ATTENDING')}>{attendancePendingId === event.id ? '저장 중…' : '이 회차 참석'}</button><button type="button" disabled={Boolean(attendancePendingId)} onClick={() => void respondToOccurrence(event, 'NOT_ATTENDING')}>이 회차 불참</button></div>
        </article>)}</div>}
    </section>
    {editing && <MeetupProposalEditDialog auth={auth} functions={functions} workspaceId={workspaceId} viewerId={viewerId} members={members} proposal={editing} initialLocation={editingLocation} onClose={() => { setEditing(null); setEditingLocation(undefined); }} onUpdated={(message) => { setEditing(null); setEditingLocation(undefined); setNotice(message); void load(); }} />}
  </section>;
}
