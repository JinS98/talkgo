import { createHash, randomBytes } from 'node:crypto';
import { type Firestore, Timestamp } from 'firebase-admin/firestore';
import type { ExternalMeetupVoteDetails, MeetupExternalVoteLink, MeetupProposalRecord, MeetupVoteChoice } from '@talkgo/contracts/meetup';
import { HttpsError } from 'firebase-functions/v2/https';
import { requireMeetupWorkspace } from './workspaceType.js';
import { assertRuntimeFeature } from './runtimeControls.js';

const idPattern = /^[A-Za-z0-9_-]{1,128}$/;
const tokenPattern = /^[A-Za-z0-9_-]{40,60}$/;
const linkLifetimeMs = 3 * 24 * 60 * 60 * 1000;
const maxLinksPerProposal = 50;

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HttpsError('invalid-argument', '외부 투표 링크 요청을 확인해 주세요.');
  return value as Record<string, unknown>;
}

function tokenValue(value: unknown): string {
  if (typeof value !== 'string' || !tokenPattern.test(value)) throw new HttpsError('not-found', '유효하지 않거나 만료된 투표 링크입니다.');
  return value;
}

function hashToken(token: string): string { return createHash('sha256').update(token).digest('hex'); }

async function requireCreator(db: Firestore, requesterId: string, workspaceId: string, proposalId: string) {
  const [workspace, member, proposalSnapshot] = await Promise.all([
    db.doc(`workspaces/${workspaceId}`).get(),
    db.doc(`workspaces/${workspaceId}/members/${requesterId}`).get(),
    db.doc(`meetupProposals/${proposalId}`).get(),
  ]);
  requireMeetupWorkspace(workspace);
  if (!member.exists) throw new HttpsError('permission-denied', '모임 공간 멤버만 투표 링크를 관리할 수 있습니다.');
  if (!proposalSnapshot.exists || proposalSnapshot.get('workspaceId') !== workspaceId) throw new HttpsError('not-found', '모임 제안을 찾을 수 없습니다.');
  if (proposalSnapshot.get('createdById') !== requesterId) throw new HttpsError('permission-denied', '모임 제안자만 외부 투표 링크를 관리할 수 있습니다.');
  return proposalSnapshot;
}

export async function createMeetupVoteLink(db: Firestore, requesterId: string, value: unknown): Promise<{ linkId: string; token: string; expiresAt: string }> {
  await assertRuntimeFeature(db, 'externalVotes');
  const input = object(value);
  if (Object.keys(input).length !== 2 || typeof input.workspaceId !== 'string' || !idPattern.test(input.workspaceId)
    || typeof input.proposalId !== 'string' || !idPattern.test(input.proposalId)) throw new HttpsError('invalid-argument', '워크스페이스와 모임 제안을 확인해 주세요.');
  await requireCreator(db, requesterId, input.workspaceId, input.proposalId);
  const now = Timestamp.now();
  const token = randomBytes(32).toString('base64url');
  const linkId = hashToken(token);
  const linkRef = db.doc(`meetupVoteLinks/${linkId}`);
  let expiresAt = now;
  await db.runTransaction(async (transaction) => {
    const workspaceRef = db.doc(`workspaces/${input.workspaceId}`);
    const memberRef = db.doc(`workspaces/${input.workspaceId}/members/${requesterId}`);
    const proposalRef = db.doc(`meetupProposals/${input.proposalId}`);
    const [workspace, member, proposalSnapshot] = await Promise.all([transaction.get(workspaceRef), transaction.get(memberRef), transaction.get(proposalRef)]);
    requireMeetupWorkspace(workspace);
    if (!member.exists) throw new HttpsError('permission-denied', '현재 모임 공간 멤버만 링크를 만들 수 있습니다.');
    if (!proposalSnapshot.exists || proposalSnapshot.get('workspaceId') !== input.workspaceId || proposalSnapshot.get('createdById') !== requesterId) throw new HttpsError('permission-denied', '투표 링크를 만들 수 없습니다.');
    const proposal = proposalSnapshot.data() as MeetupProposalRecord<Timestamp>;
    if (proposal.status !== 'OPEN' || proposal.responseDeadlineAt.toMillis() <= now.toMillis()) throw new HttpsError('failed-precondition', '응답 중인 모임 제안에서만 링크를 만들 수 있습니다.');
    const linkCount = Number(proposal.externalVoteLinkCount ?? 0);
    if (linkCount >= maxLinksPerProposal) throw new HttpsError('resource-exhausted', '이 제안의 외부 투표 링크 생성 한도에 도달했습니다.');
    expiresAt = Timestamp.fromMillis(Math.min(now.toMillis() + linkLifetimeMs, proposal.responseDeadlineAt.toMillis()));
    transaction.create(linkRef, {
      workspaceId: input.workspaceId, proposalId: input.proposalId, proposalVersion: proposal.version,
      createdById: requesterId, status: 'ACTIVE', expiresAt, createdAt: now, choice: null,
    });
    transaction.update(proposalRef, { externalVoteLinkCount: linkCount + 1 });
  });
  return { linkId, token, expiresAt: expiresAt.toDate().toISOString() };
}

export async function listMeetupVoteLinks(db: Firestore, requesterId: string, value: unknown): Promise<{ links: MeetupExternalVoteLink<Timestamp>[] }> {
  const input = object(value);
  if (Object.keys(input).length !== 2 || typeof input.workspaceId !== 'string' || !idPattern.test(input.workspaceId)
    || typeof input.proposalId !== 'string' || !idPattern.test(input.proposalId)) throw new HttpsError('invalid-argument', '워크스페이스와 모임 제안을 확인해 주세요.');
  const proposalSnapshot = await requireCreator(db, requesterId, input.workspaceId, input.proposalId);
  const now = Timestamp.now();
  const snapshots = await db.collection('meetupVoteLinks').where('proposalId', '==', input.proposalId).limit(50).get();
  const links = snapshots.docs.map((snapshot) => {
    const data = snapshot.data();
    const stale = data.proposalVersion !== proposalSnapshot.get('version') || proposalSnapshot.get('status') !== 'OPEN';
    const expired = data.expiresAt instanceof Timestamp && data.expiresAt.toMillis() <= now.toMillis();
    const status = data.status === 'USED' ? 'USED' : data.status === 'REVOKED' ? 'REVOKED' : stale || expired ? 'EXPIRED' : 'ACTIVE';
    const choice = data.choice === 'YES' || data.choice === 'CHANGE_REQUEST' || data.choice === 'DECLINE' ? data.choice : null;
    return { id: snapshot.id, status, expiresAt: data.expiresAt, createdAt: data.createdAt, choice } as MeetupExternalVoteLink<Timestamp>;
  });
  links.sort((a, b) => b.createdAt.toMillis() - a.createdAt.toMillis());
  return { links };
}

export async function revokeMeetupVoteLink(db: Firestore, requesterId: string, value: unknown): Promise<{ revoked: boolean }> {
  const input = object(value);
  if (Object.keys(input).length !== 3 || typeof input.workspaceId !== 'string' || !idPattern.test(input.workspaceId)
    || typeof input.proposalId !== 'string' || !idPattern.test(input.proposalId)
    || typeof input.linkId !== 'string' || !/^[a-f0-9]{64}$/.test(input.linkId)) throw new HttpsError('invalid-argument', '투표 링크를 확인해 주세요.');
  await requireCreator(db, requesterId, input.workspaceId, input.proposalId);
  const linkRef = db.doc(`meetupVoteLinks/${input.linkId}`);
  await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(linkRef);
    if (!snapshot.exists || snapshot.get('workspaceId') !== input.workspaceId || snapshot.get('proposalId') !== input.proposalId) throw new HttpsError('not-found', '투표 링크를 찾을 수 없습니다.');
    if (snapshot.get('status') !== 'ACTIVE') throw new HttpsError('failed-precondition', '이미 응답했거나 만료·철회된 링크입니다.');
    transaction.update(linkRef, { status: 'REVOKED', revokedAt: Timestamp.now(), revokedById: requesterId });
  });
  return { revoked: true };
}

export async function getExternalMeetupVote(db: Firestore, value: unknown): Promise<ExternalMeetupVoteDetails> {
  await assertRuntimeFeature(db, 'externalVotes');
  const input = object(value);
  if (Object.keys(input).length !== 1 || !('token' in input)) throw new HttpsError('invalid-argument', '투표 링크를 확인해 주세요.');
  const token = tokenValue(input.token);
  const link = await db.doc(`meetupVoteLinks/${hashToken(token)}`).get();
  if (!link.exists || link.get('status') !== 'ACTIVE' || !(link.get('expiresAt') instanceof Timestamp)
    || link.get('expiresAt').toMillis() <= Date.now()) throw new HttpsError('not-found', '유효하지 않거나 만료된 투표 링크입니다.');
  const proposalSnapshot = await db.doc(`meetupProposals/${link.get('proposalId')}`).get();
  if (!proposalSnapshot.exists || proposalSnapshot.get('workspaceId') !== link.get('workspaceId')
    || proposalSnapshot.get('version') !== link.get('proposalVersion') || proposalSnapshot.get('status') !== 'OPEN') {
    throw new HttpsError('failed-precondition', '제안이 변경되었거나 응답이 마감되어 이 링크를 사용할 수 없습니다.');
  }
  const proposal = proposalSnapshot.data() as MeetupProposalRecord<Timestamp>;
  if (proposal.responseDeadlineAt.toMillis() <= Date.now()) throw new HttpsError('deadline-exceeded', '모임 응답 기한이 지났습니다.');
  return {
    title: proposal.title,
    startsAt: proposal.startsAt?.toDate().toISOString() ?? null,
    endsAt: proposal.endsAt?.toDate().toISOString() ?? null,
    timeZone: proposal.timeZone,
    location: proposal.location,
    responseDeadlineAt: proposal.responseDeadlineAt.toDate().toISOString(),
  };
}

export async function submitExternalMeetupVote(db: Firestore, value: unknown): Promise<{ submitted: boolean }> {
  await assertRuntimeFeature(db, 'externalVotes');
  const input = object(value);
  if (Object.keys(input).length !== 4 || !('token' in input) || !['YES', 'CHANGE_REQUEST', 'DECLINE'].includes(String(input.choice))
    || typeof input.respondentName !== 'string' || input.respondentName.trim().length < 1 || input.respondentName.trim().length > 80
    || typeof input.respondentEmail !== 'string' || input.respondentEmail.trim().length > 254
    || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.respondentEmail.trim())) throw new HttpsError('invalid-argument', '이름, 이메일, 참석 응답을 확인해 주세요.');
  const token = tokenValue(input.token);
  const linkId = hashToken(token);
  const linkRef = db.doc(`meetupVoteLinks/${linkId}`);
  const respondentEmail = input.respondentEmail.trim().toLocaleLowerCase('en-US');
  const respondentHash = hashToken(`${respondentEmail}`);
  const respondentName = input.respondentName.trim();
  await db.runTransaction(async (transaction) => {
    const linkSnapshot = await transaction.get(linkRef);
    if (!linkSnapshot.exists || linkSnapshot.get('status') !== 'ACTIVE' || !(linkSnapshot.get('expiresAt') instanceof Timestamp)
      || linkSnapshot.get('expiresAt').toMillis() <= Date.now()) throw new HttpsError('not-found', '유효하지 않거나 이미 사용한 투표 링크입니다.');
    const proposalRef = db.doc(`meetupProposals/${linkSnapshot.get('proposalId')}`);
    const proposalSnapshot = await transaction.get(proposalRef);
    if (!proposalSnapshot.exists || proposalSnapshot.get('workspaceId') !== linkSnapshot.get('workspaceId')
      || proposalSnapshot.get('version') !== linkSnapshot.get('proposalVersion') || proposalSnapshot.get('status') !== 'OPEN') {
      throw new HttpsError('failed-precondition', '제안이 변경되었거나 응답이 마감되어 이 링크를 사용할 수 없습니다.');
    }
    const proposal = proposalSnapshot.data() as MeetupProposalRecord<Timestamp>;
    if (proposal.responseDeadlineAt.toMillis() <= Date.now()) throw new HttpsError('deadline-exceeded', '모임 응답 기한이 지났습니다.');
    const respondentRef = db.doc(`meetupProposals/${proposalRef.id}/externalRespondents/${respondentHash}`);
    const respondentSnapshot = await transaction.get(respondentRef);
    if (respondentSnapshot.exists) throw new HttpsError('already-exists', '이 이메일 주소로는 이미 이 모임에 응답했습니다.');
    transaction.create(db.doc(`meetupProposals/${proposalRef.id}/externalVotes/${linkId}`), {
      proposalVersion: proposal.version, choice: input.choice as MeetupVoteChoice, respondentName, respondedAt: Timestamp.now(),
    });
    transaction.create(respondentRef, { voteId: linkId, respondentName, createdAt: Timestamp.now() });
    transaction.update(linkRef, { status: 'USED', choice: input.choice, usedAt: Timestamp.now() });
  });
  return { submitted: true };
}
