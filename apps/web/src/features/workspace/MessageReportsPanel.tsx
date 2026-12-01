import { useCallback, useEffect, useState } from 'react';
import type { Auth } from 'firebase/auth';
import type { Functions } from 'firebase/functions';
import { callWorkspace } from './workspaceApi';
import styles from './WorkspaceGate.module.scss';

interface Report {
  reportId: string;
  reporterId: string;
  senderId: string;
  sourceType: string;
  content: string;
  reason: string;
  status: string;
  createdAt: string;
}

const reasonNames: Record<string, string> = { spam: '스팸', abuse: '괴롭힘 또는 부적절한 내용', other: '기타' };

export function MessageReportsPanel({ auth, functions, workspaceId, memberNames }: {
  auth: Auth; functions: Functions; workspaceId: string; memberNames: Record<string, string>;
}) {
  const [reports, setReports] = useState<Report[]>([]);
  const [loading, setLoading] = useState(true);
  const [pendingId, setPendingId] = useState('');
  const [error, setError] = useState('');
  const refresh = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const result = await callWorkspace<{ reports: Report[] }>(auth, functions, 'listMessageReports', { workspaceId });
      setReports(result.reports);
    } catch { setError('신고 목록을 불러오지 못했습니다. 다시 시도해 주세요.'); }
    finally { setLoading(false); }
  }, [auth, functions, workspaceId]);

  useEffect(() => { const timer = setTimeout(() => { void refresh(); }, 0); return () => clearTimeout(timer); }, [refresh]);

  async function resolve(reportId: string, action: 'reviewed' | 'dismissed') {
    setPendingId(reportId); setError('');
    try {
      await callWorkspace(auth, functions, 'resolveMessageReport', { reportId, action });
      setReports((current) => current.map((item) => item.reportId === reportId ? { ...item, status: action } : item));
    } catch { setError('신고 처리에 실패했습니다. 새로고침 후 다시 시도해 주세요.'); }
    finally { setPendingId(''); }
  }

  return <section className={`${styles.managementCard} ${styles.wideCard}`} aria-labelledby="reports-title">
    <div className={styles.cardHeading}><h2 id="reports-title">메시지 신고</h2><div className={styles.cardActions}><span>{reports.filter((item) => item.status === 'open').length}건 대기</span><button type="button" disabled={loading} onClick={() => void refresh()}>새로고침</button></div></div>
    <p className={styles.helper}>신고된 메시지 내용만 표시됩니다. 검토 완료와 기각은 기록 상태를 바꾸며 메시지를 삭제하지 않습니다.</p>
    {error && <p className={styles.error} role="alert">{error}</p>}
    {loading ? <p className={styles.empty}>신고를 불러오는 중…</p> : reports.length === 0 ? <p className={styles.empty}>접수된 신고가 없습니다.</p> : <ul className={styles.reportList}>{reports.map((report) => <li key={report.reportId}>
      <div className={styles.reportMeta}><strong>{reasonNames[report.reason] ?? report.reason}</strong><span>{report.sourceType === 'dm' ? 'DM' : '채널'} · {report.status === 'open' ? '검토 대기' : report.status === 'reviewed' ? '검토 완료' : '기각'}</span></div>
      <p>{report.content}</p><small>작성 {memberNames[report.senderId] ?? '멤버'} · 신고 {memberNames[report.reporterId] ?? '멤버'} · {report.createdAt ? new Date(report.createdAt).toLocaleString('ko-KR') : ''}</small>
      {report.status === 'open' && <div className={styles.reportActions}><button type="button" disabled={Boolean(pendingId)} onClick={() => void resolve(report.reportId, 'reviewed')}>검토 완료</button><button type="button" disabled={Boolean(pendingId)} onClick={() => void resolve(report.reportId, 'dismissed')}>기각</button></div>}
    </li>)}</ul>}
  </section>;
}
