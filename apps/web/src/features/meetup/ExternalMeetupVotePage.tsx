import { useEffect, useState } from 'react';
import { httpsCallable, type Functions } from 'firebase/functions';
import { useParams } from 'react-router';
import type { ExternalMeetupVoteDetails, MeetupVoteChoice } from '@talkgo/contracts/meetup';
import styles from './ExternalMeetupVotePage.module.scss';

const choiceLabels: { choice: MeetupVoteChoice; label: string; description: string }[] = [
  { choice: 'YES', label: '참석 가능', description: '제안된 일정에 참석할 수 있습니다.' },
  { choice: 'CHANGE_REQUEST', label: '일정 조정 필요', description: '시간이나 장소 조정이 필요합니다.' },
  { choice: 'DECLINE', label: '참석 어려움', description: '제안된 일정에 참석하기 어렵습니다.' },
];

export function ExternalMeetupVotePage({ functions }: { functions: Functions }) {
  const { token = '' } = useParams();
  const [details, setDetails] = useState<ExternalMeetupVoteDetails | null>(null);
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState(false);
  const [choice, setChoice] = useState<MeetupVoteChoice>('YES');
  const [error, setError] = useState('');
  const [submitted, setSubmitted] = useState(false);

  useEffect(() => {
    let active = true;
    setLoading(true); setError('');
    void httpsCallable<{ token: string }, ExternalMeetupVoteDetails>(functions, 'getExternalMeetupVote')({ token })
      .then(({ data }) => { if (active) setDetails(data); })
      .catch(() => { if (active) setError('이 투표 링크는 사용할 수 없습니다. 만료, 철회 또는 이미 제출된 링크인지 확인해 주세요.'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [functions, token]);

  async function submit() {
    if (pending || submitted) return;
    setPending(true); setError('');
    try {
      await httpsCallable<{ token: string; choice: MeetupVoteChoice }, { submitted: boolean }>(functions, 'submitExternalMeetupVoteCallable')({ token, choice });
      setSubmitted(true);
    } catch { setError('응답을 저장하지 못했습니다. 링크가 만료됐거나 제안이 변경됐을 수 있습니다.'); }
    finally { setPending(false); }
  }

  const date = (value: string | null) => value
    ? new Intl.DateTimeFormat('ko-KR', { timeZone: details?.timeZone ?? 'Asia/Seoul', dateStyle: 'full', timeStyle: 'short' }).format(new Date(value))
    : '일정 조정 중';

  return <main className={styles.page}>
    <section className={styles.card} aria-labelledby="external-vote-title">
      <p className={styles.eyebrow}>TALKGO MEETUP</p>
      {loading ? <p className={styles.status} role="status">투표 링크를 확인하는 중입니다…</p>
        : submitted ? <div className={styles.success} role="status"><span aria-hidden="true">✓</span><h1 id="external-vote-title">응답을 제출했습니다</h1><p>이 링크는 한 번만 사용할 수 있습니다. 이 화면에서는 초대된 모임의 정보만 확인할 수 있습니다.</p></div>
          : details ? <>
            <h1 id="external-vote-title">모임 참석 응답</h1>
            <section className={styles.meetup}><span>초대된 모임</span><h2>{details.title}</h2><p>{date(details.startsAt)}{details.endsAt ? ` – ${date(details.endsAt)}` : ''}</p><p>{details.location ?? '장소 미정'}</p><small>응답 기한 {date(details.responseDeadlineAt)}</small></section>
            <fieldset className={styles.choices}><legend>참석 여부</legend>{choiceLabels.map((item) => <label key={item.choice} className={choice === item.choice ? styles.selected : ''}><input type="radio" name="vote" value={item.choice} checked={choice === item.choice} onChange={() => setChoice(item.choice)} /><span><strong>{item.label}</strong><small>{item.description}</small></span></label>)}</fieldset>
            {error && <p className={styles.error} role="alert">{error}</p>}
            <button className={styles.submit} type="button" disabled={pending} onClick={() => void submit()}>{pending ? '응답 저장 중…' : '응답 제출'}</button>
          </> : <div className={styles.errorState} role="alert"><h1 id="external-vote-title">투표 링크를 열 수 없습니다</h1><p>{error || '모임 제안이 변경됐거나 응답 기한이 지났습니다.'}</p></div>}
      <p className={styles.privacy}>이 일회용 링크는 초대된 모임 한 건에만 연결됩니다. 채팅, 멤버 목록, 다른 모임에는 접근할 수 없습니다.</p>
    </section>
  </main>;
}
