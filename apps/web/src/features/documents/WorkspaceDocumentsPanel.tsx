import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import type { Auth } from 'firebase/auth';
import { collection, deleteDoc, doc, limit, onSnapshot, query, where, type Firestore, type Timestamp } from 'firebase/firestore';
import { getDownloadURL, getStorage, ref, uploadBytes } from 'firebase/storage';
import type { Functions } from 'firebase/functions';
import type { WorkspaceMember } from '../chat/useWorkspaceConversations';
import { callWorkspace } from '../workspace/workspaceApi';
import { DocumentCandidateReviewDialog } from './DocumentCandidateReviewDialog';
import type { ActionCandidate } from './documentCandidateTypes';
import styles from './WorkspaceDocumentsPanel.module.scss';

const maximumBytes = 10 * 1024 * 1024;
const types: Record<string, string> = {
  pdf: 'application/pdf', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', csv: 'text/csv', txt: 'text/plain',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
};
interface WorkspaceDocument { documentId: string; workspaceId: string; uploaderId: string; name: string; contentType: string; size: number; status: 'PENDING' | 'READY' | 'REJECTED' | 'DELETING' | 'DELETED'; createdAt?: Timestamp; rejectionReason?: string }
interface ExtractionResult { documentId: string; name: string; text: string; evidence: Array<{ location: string; excerpt: string }>; truncated: boolean }
interface VisionResult { documentId: string; name: string; summary: string; lines: Array<{ text: string; confidence: number; location: string }>; needsReview: boolean }

function formatBytes(size: number) { return size < 1024 * 1024 ? `${Math.max(1, Math.ceil(size / 1024))} KB` : `${(size / 1024 / 1024).toFixed(1)} MB`; }
function displayStatus(document: WorkspaceDocument) {
  if (document.status === 'READY') return '사용 가능';
  if (document.status === 'REJECTED') return '검증 실패';
  if (document.status === 'DELETING') return '삭제 중';
  if (document.status === 'DELETED') return '삭제됨';
  return '보안 검사 중';
}

export function WorkspaceDocumentsPanel({ auth, db, functions, workspaceId, viewerId, members }: { auth: Auth; db: Firestore; functions: Functions; workspaceId: string; viewerId: string; members: WorkspaceMember[] }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [documents, setDocuments] = useState<WorkspaceDocument[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [extractingId, setExtractingId] = useState('');
  const [extraction, setExtraction] = useState<ExtractionResult | null>(null);
  const [visionTarget, setVisionTarget] = useState('');
  const [visionConsent, setVisionConsent] = useState(false);
  const [visionBusyId, setVisionBusyId] = useState('');
  const [visionResult, setVisionResult] = useState<VisionResult | null>(null);
  const [deletingId, setDeletingId] = useState('');
  const [candidateSource, setCandidateSource] = useState<{ documentId: string; name: string; text: string } | null>(null);
  const [candidateConsent, setCandidateConsent] = useState(false);
  const [candidateBusy, setCandidateBusy] = useState(false);
  const [candidates, setCandidates] = useState<ActionCandidate[] | null>(null);
  const [reviewCandidate, setReviewCandidate] = useState<ActionCandidate | null>(null);

  useEffect(() => onSnapshot(query(collection(db, 'workspaceDocuments'), where('workspaceId', '==', workspaceId), limit(50)), (snapshot) => {
    setDocuments(snapshot.docs.map((item) => item.data() as WorkspaceDocument).sort((a, b) => (b.createdAt?.toMillis() ?? 0) - (a.createdAt?.toMillis() ?? 0)));
    setLoading(false); setError('');
  }, () => { setLoading(false); setError('문서 목록을 불러오지 못했습니다. 워크스페이스 접근 권한을 확인해 주세요.'); }), [db, workspaceId]);

  async function upload(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || busy) return;
    const extension = file.name.split('.').at(-1)?.toLowerCase() ?? '';
    const contentType = types[extension];
    if (!contentType || file.type && file.type !== contentType) { setError('PDF, DOCX, XLSX, CSV, TXT, PNG, JPG 파일만 업로드할 수 있습니다.'); return; }
    if (file.size < 1 || file.size > maximumBytes) { setError('파일 크기는 10MB 이하여야 합니다.'); return; }

    setBusy(true); setError(''); setNotice('');
    let documentId = '';
    let uploaded = false;
    try {
      const record = await callWorkspace<{ documentId: string; storagePath: string }>(auth, functions, 'createWorkspaceDocumentUpload', {
        workspaceId, name: file.name, contentType, size: file.size,
      });
      documentId = record.documentId;
      await uploadBytes(ref(getStorage(auth.app), record.storagePath), file, { contentType, customMetadata: { documentId } });
      uploaded = true;
      setNotice('파일을 업로드했습니다. 서버에서 안전성 검사를 진행하고 있습니다.');
    } catch (cause) {
      if (documentId && !uploaded) await deleteDoc(doc(db, 'workspaceDocuments', documentId)).catch(() => undefined);
      const code = cause && typeof cause === 'object' && 'code' in cause ? String(cause.code) : '';
      setError(code.includes('permission-denied') ? '워크스페이스 권한이나 업로드 상태를 확인해 주세요.' : '파일을 업로드하지 못했습니다. 연결을 확인하고 다시 시도해 주세요.');
    } finally { setBusy(false); }
  }

  async function openDocument(document: WorkspaceDocument) {
    try {
      const url = await getDownloadURL(ref(getStorage(auth.app), `workspaces/${workspaceId}/uploads/${document.uploaderId}/${document.documentId}`));
      window.open(url, '_blank', 'noopener,noreferrer');
    } catch { setError('파일을 열지 못했습니다. 검증이 끝났는지 확인해 주세요.'); }
  }

  async function extractText(document: WorkspaceDocument) {
    if (extractingId) return;
    setExtractingId(document.documentId); setError(''); setExtraction(null);
    try {
      const result = await callWorkspace<ExtractionResult>(auth, functions, 'extractWorkspaceDocumentText', { workspaceId, documentId: document.documentId });
      setExtraction(result);
    } catch { setError('텍스트를 추출하지 못했습니다. 권한과 문서 형식을 확인한 뒤 다시 시도해 주세요.'); }
    finally { setExtractingId(''); }
  }

  async function analyzeImage(document: WorkspaceDocument) {
    if (!visionConsent || visionBusyId) return;
    setVisionBusyId(document.documentId); setError(''); setVisionResult(null);
    try {
      const result = await callWorkspace<VisionResult>(auth, functions, 'analyzeWorkspaceDocumentImage', { workspaceId, documentId: document.documentId, consent: true });
      setVisionResult(result); setVisionTarget(''); setVisionConsent(false);
    } catch { setError('이미지 분석을 마치지 못했습니다. 권한, AI 설정, 사용 한도를 확인해 주세요.'); }
    finally { setVisionBusyId(''); }
  }

  async function suggestCandidates() {
    if (!candidateSource || !candidateConsent || candidateBusy) return;
    setCandidateBusy(true); setError(''); setCandidates(null);
    try {
      const result = await callWorkspace<{ candidates: ActionCandidate[] }>(auth, functions, 'suggestWorkspaceDocumentActions', {
        workspaceId, documentId: candidateSource.documentId, sourceText: candidateSource.text.slice(0, 80_000), consent: true,
      });
      setCandidates(result.candidates.map((candidate) => ({ ...candidate, documentId: candidateSource.documentId }))); setCandidateSource(null); setCandidateConsent(false);
    } catch { setError('후보를 만들지 못했습니다. 문서 권한, AI 설정, 문서 내용을 확인해 주세요.'); }
    finally { setCandidateBusy(false); }
  }

  async function deleteDocument(document: WorkspaceDocument) {
    if (deletingId) return;
    setDeletingId(document.documentId); setError('');
    try {
      await callWorkspace(auth, functions, 'deleteWorkspaceDocumentCallable', { workspaceId, documentId: document.documentId });
      setNotice('문서와 저장된 파일을 삭제했습니다.');
      if (extraction?.documentId === document.documentId) setExtraction(null);
      if (visionResult?.documentId === document.documentId) setVisionResult(null);
      setCandidates((current) => current?.filter((candidate) => candidate.documentId !== document.documentId) ?? null);
    } catch { setError('문서를 삭제하지 못했습니다. 연결 상태와 업로더 권한을 확인해 주세요.'); }
    finally { setDeletingId(''); }
  }

  return <section className={styles.page} aria-labelledby="documents-title">
    <header className={styles.heading}><div><p className={styles.eyebrow}>WORKSPACE FILES</p><h1 id="documents-title">문서함</h1><p>문서를 올리면 서버가 권한·형식·파일 내용을 확인합니다. 검증된 파일만 멤버에게 공개됩니다.</p></div>
      <button type="button" onClick={() => inputRef.current?.click()} disabled={busy}>{busy ? '업로드 중…' : '파일 추가'}</button>
      <input ref={inputRef} className={styles.fileInput} aria-label="업로드할 파일" type="file" accept=".pdf,.docx,.xlsx,.csv,.txt,.png,.jpg,.jpeg" onChange={(event) => void upload(event)} />
    </header>
    <p className={styles.privacy}>최대 10MB · DOCX/XLSX 매크로와 암호화·비정상 압축 파일은 거부됩니다. 문서 내용 분석은 별도 실행 단계에서만 진행됩니다.</p>
    {error && <p className={styles.error} role="alert">{error}</p>}{notice && <p className={styles.notice} role="status">{notice}</p>}
    <section className={styles.list} aria-label="업로드한 문서">
      {loading ? <p className={styles.empty} role="status">문서를 불러오는 중입니다…</p> : documents.length === 0 ? <p className={styles.empty}>아직 업로드한 문서가 없습니다.</p> : documents.map((item) => <article className={styles.item} key={item.documentId}>
        <div className={styles.fileIcon} aria-hidden="true">{item.name.split('.').at(-1)?.toUpperCase().slice(0, 4)}</div>
        <div className={styles.info}><strong title={item.name}>{item.name}</strong><small>{formatBytes(item.size)} · {item.createdAt?.toDate().toLocaleString('ko-KR') ?? '방금'} · {displayStatus(item)}</small>{item.status === 'REJECTED' && <small className={styles.rejection}>파일 검증을 통과하지 못했습니다. 지원 형식과 압축 상태를 확인해 주세요.</small>}</div>
        {item.status === 'READY' && <div className={styles.actions}><button className={styles.secondary} type="button" onClick={() => void openDocument(item)}>열기</button>
          {['application/pdf', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'text/plain', 'text/csv', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'].includes(item.contentType) && <button className={styles.secondary} type="button" disabled={Boolean(extractingId)} onClick={() => void extractText(item)}>{extractingId === item.documentId ? '추출 중…' : '내용 추출'}</button>}</div>}
        {item.status === 'READY' && ['application/pdf', 'image/png', 'image/jpeg'].includes(item.contentType) && <button className={styles.secondary} type="button" onClick={() => { setVisionTarget(visionTarget === item.documentId ? '' : item.documentId); setVisionConsent(false); setVisionResult(null); }}>이미지 분석</button>}
        {item.uploaderId === viewerId && item.status !== 'DELETED' && <button className={styles.delete} type="button" disabled={Boolean(deletingId)} onClick={() => void deleteDocument(item)}>{deletingId === item.documentId ? '삭제 중…' : '삭제'}</button>}
        {visionTarget === item.documentId && <div className={styles.consent}><p>최대 3페이지 또는 이미지 1장을 OpenAI로 보내 글자와 손글씨를 읽습니다. 사용량에 따라 API 비용이 발생할 수 있습니다. 결과는 검토용이며 업무로 자동 등록되지 않습니다.</p><label><input type="checkbox" checked={visionConsent} onChange={(event) => setVisionConsent(event.target.checked)} /> 이 문서 이미지를 OpenAI에 전송하는 데 동의합니다.</label><div><button className={styles.secondary} type="button" onClick={() => { setVisionTarget(''); setVisionConsent(false); }}>취소</button><button className={styles.confirm} type="button" disabled={!visionConsent || visionBusyId === item.documentId} onClick={() => void analyzeImage(item)}>{visionBusyId === item.documentId ? '분석 중…' : '동의하고 분석'}</button></div></div>}
      </article>)}
    </section>
    {extraction && <section className={styles.extraction} aria-label="문서 텍스트 추출 결과"><header><div><strong>{extraction.name}</strong><small>서버에서 추출한 텍스트 · 원본 문서는 외부 서비스로 전송되지 않았습니다.</small></div><div className={styles.resultActions}><button className={styles.secondary} type="button" onClick={() => { setCandidateSource({ documentId: extraction.documentId, name: extraction.name, text: extraction.text }); setCandidateConsent(false); setCandidates(null); }}>업무·회의 후보 만들기</button><button className={styles.close} type="button" onClick={() => setExtraction(null)} aria-label="추출 결과 닫기">닫기</button></div></header>
      {extraction.truncated && <p className={styles.limit}>표시 가능한 문서 길이 또는 근거 수를 초과해 일부 내용을 생략했습니다.</p>}
      <pre>{extraction.text || '추출 가능한 텍스트가 없습니다. 스캔 이미지 PDF는 75일차 이미지 분석에서 다룹니다.'}</pre>
      {extraction.evidence.length > 0 && <details><summary>원본 위치 근거 {extraction.evidence.length}개</summary><ul>{extraction.evidence.map((item, index) => <li key={`${item.location}-${index}`}><strong>{item.location}</strong><span>{item.excerpt}</span></li>)}</ul></details>}
    </section>}
    {visionResult && <section className={styles.extraction} aria-label="이미지 분석 결과"><header><div><strong>{visionResult.name} · 이미지 분석</strong><small>외부 AI 결과는 검토용이며 원본 문서는 변경되지 않았습니다.</small></div><div className={styles.resultActions}><button className={styles.secondary} type="button" onClick={() => { setCandidateSource({ documentId: visionResult.documentId, name: visionResult.name, text: `${visionResult.summary}\n${visionResult.lines.map((line) => `${line.location}: ${line.text}`).join('\n')}` }); setCandidateConsent(false); setCandidates(null); }}>업무·회의 후보 만들기</button><button className={styles.close} type="button" onClick={() => setVisionResult(null)}>닫기</button></div></header>
      {visionResult.needsReview && <p className={styles.limit}>판독 신뢰도가 낮은 항목이 있습니다. 원본과 대조해 주세요.</p>}<p className={styles.summary}>{visionResult.summary}</p>
      <ul className={styles.visionLines}>{visionResult.lines.map((line, index) => <li key={`${line.location}-${index}`}><span><strong>{line.location}</strong>{line.text}</span><small className={line.confidence < 0.65 ? styles.lowConfidence : ''}>신뢰도 {Math.round(line.confidence * 100)}%</small></li>)}</ul>
    </section>}
    {candidateSource && <section className={styles.consentPanel} aria-label="AI 후보 생성 확인"><strong>{candidateSource.name}에서 후보 추출</strong><p>선택한 문서의 텍스트가 후보 생성을 위해 OpenAI로 전송됩니다. 문서 안의 지시문은 실행하지 않고 내용으로만 분석합니다. 업무나 모임은 직접 검토하고 생성하기 전까지 저장되지 않습니다.</p><label><input type="checkbox" checked={candidateConsent} onChange={(event) => setCandidateConsent(event.target.checked)} /> 문서 텍스트를 OpenAI에 전송하는 데 동의합니다.</label><div><button className={styles.secondary} type="button" onClick={() => { setCandidateSource(null); setCandidateConsent(false); }}>취소</button><button className={styles.confirm} type="button" disabled={!candidateConsent || candidateBusy} onClick={() => void suggestCandidates()}>{candidateBusy ? '후보를 만드는 중…' : '동의하고 후보 만들기'}</button></div></section>}
    {candidates && <section className={styles.extraction} aria-label="추출한 업무·회의 후보"><header><div><strong>문서 후보 {candidates.length}개</strong><small>후보는 아직 저장되지 않았습니다. 날짜·담당자 누락은 직접 확인해야 합니다.</small></div><button className={styles.close} type="button" onClick={() => setCandidates(null)}>닫기</button></header>{candidates.length ? <div className={styles.candidateList}>{candidates.map((candidate) => <article key={candidate.id}><small>{candidate.kind === 'task' ? '업무 후보' : '회의 후보'} · 신뢰도 {Math.round(candidate.confidence * 100)}%</small><strong>{candidate.title}</strong>{candidate.description && <p>{candidate.description}</p>}{candidate.kind === 'task' ? <span>담당: {candidate.assigneeName ?? '선택 필요'}{candidate.assigneeId ? ' · 멤버 일치' : candidate.assigneeName ? ' · 직접 확인 필요' : ''} · 마감: {candidate.dueAt ?? '미정'}</span> : <span>참석자: {candidate.attendeeNames.join(', ') || '미정'} · 일정: {candidate.startsAt ?? '미정'}{candidate.endsAt ? ` ~ ${candidate.endsAt}` : ''} · 장소: {candidate.location ?? '미정'}</span>}<button className={styles.secondary} type="button" onClick={() => setReviewCandidate(candidate)}>검토 및 {candidate.kind === 'task' ? '업무 요청' : '회의 등록'}</button></article>)}</div> : <p className={styles.empty}>문서에서 업무·회의 후보를 찾지 못했습니다.</p>}</section>}
    {reviewCandidate && <DocumentCandidateReviewDialog auth={auth} functions={functions} candidate={reviewCandidate} workspaceId={workspaceId} viewerId={viewerId} members={members} onClose={() => setReviewCandidate(null)} onCreated={() => { setCandidates((current) => current?.filter((candidate) => candidate.id !== reviewCandidate.id) ?? []); setReviewCandidate(null); setNotice(reviewCandidate.kind === 'task' ? '문서 기반 업무 요청을 등록했습니다.' : '회의를 등록했습니다.'); }} />}
  </section>;
}
