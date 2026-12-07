import { useEffect, useState, type FormEvent } from 'react';
import type { Auth } from 'firebase/auth';
import type { Functions } from 'firebase/functions';
import type { MeetupOriginPreferences, MeetupTransportMode } from '@talkgo/contracts/meetup';
import { callWorkspace } from '../workspace/workspaceApi';
import styles from './MeetupOriginSettings.module.scss';

const modeLabels: Record<MeetupTransportMode, string> = { WALK: '도보', TRANSIT: '대중교통', CAR: '자가용', TAXI: '택시', OTHER: '기타' };

export function MeetupOriginSettings({ auth, functions }: { auth: Auth; functions: Functions }) {
  const [originArea, setOriginArea] = useState('');
  const [transportMode, setTransportMode] = useState<MeetupTransportMode>('TRANSIT');
  const [dayOfOriginArea, setDayOfOriginArea] = useState('');
  const [dayOfTransportMode, setDayOfTransportMode] = useState<MeetupTransportMode | ''>('');
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    let active = true;
    void callWorkspace<MeetupOriginPreferences<import('firebase/firestore').Timestamp>>(auth, functions, 'getMyMeetupOriginPreferences', {})
      .then((preferences) => {
        if (!active) return;
        setOriginArea(preferences.originArea ?? '');
        setTransportMode(preferences.transportMode);
        setDayOfOriginArea(preferences.dayOfOriginArea ?? '');
        setDayOfTransportMode(preferences.dayOfTransportMode ?? '');
      })
      .catch(() => { if (active) setError('비공개 출발 정보를 불러오지 못했습니다.'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [auth, functions]);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    setPending(true); setError(''); setNotice('');
    try {
      await callWorkspace(auth, functions, 'updateMyMeetupOriginPreferences', {
        originArea: originArea.trim() || null,
        transportMode,
        dayOfOriginArea: dayOfOriginArea.trim() || null,
        dayOfTransportMode: dayOfTransportMode || null,
      });
      setNotice('내 출발 설정을 저장했습니다. 장소 추천이 필요할 때만 사용됩니다.');
    } catch { setError('출발 설정을 저장하지 못했습니다. 입력값과 연결 상태를 확인해 주세요.'); }
    finally { setPending(false); }
  }

  return <details className={styles.card}>
    <summary><span><strong>내 출발 정보</strong><small>다른 멤버에게 공개되지 않습니다.</small></span><span className={styles.chevron} aria-hidden="true">⌄</span></summary>
    <form onSubmit={(event) => void save(event)}>
      <p className={styles.privacy}>역이나 동네처럼 대략적인 위치만 입력하세요. 이 정보는 본인 계정에 비공개로 저장되며 장소 추천 계산에만 사용됩니다.</p>
      <div className={styles.fields}>
        <label>기본 출발 역·지역<input value={originArea} onChange={(event) => setOriginArea(event.target.value)} maxLength={80} placeholder="예: 강남역, 수원시" disabled={loading || pending} /></label>
        <label>이동 수단<select value={transportMode} onChange={(event) => setTransportMode(event.target.value as MeetupTransportMode)} disabled={loading || pending}>{Object.entries(modeLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
        <label>모임 당일 출발 역·지역 <small>선택 사항</small><input value={dayOfOriginArea} onChange={(event) => setDayOfOriginArea(event.target.value)} maxLength={80} placeholder="기본 출발지 대신 사용할 지역" disabled={loading || pending} /></label>
        <label>당일 이동 수단 <small>선택 사항</small><select value={dayOfTransportMode} onChange={(event) => setDayOfTransportMode(event.target.value as MeetupTransportMode | '')} disabled={loading || pending}><option value="">기본 이동 수단 사용</option>{Object.entries(modeLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
      </div>
      <div className={styles.footer}>{error && <p role="alert">{error}</p>}{notice && <p role="status">{notice}</p>}<button type="submit" disabled={loading || pending}>{loading ? '불러오는 중…' : pending ? '저장 중…' : '내 설정 저장'}</button></div>
    </form>
  </details>;
}
