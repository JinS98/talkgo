import assert from 'node:assert/strict';
import { deleteApp, initializeApp } from 'firebase-admin/app';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import { createMeetupVoteLink, revokeMeetupVoteLink, submitExternalMeetupVote } from '../lib/meetupExternalVotes.js';

assert.equal(process.env.GCLOUD_PROJECT, 'demo-taskgo');
const app = initializeApp({ projectId: 'demo-taskgo' }, 'external-vote-security-test');
const db = getFirestore(app);
const suffix = Date.now().toString(36);
const workspaceId = `vote-test-${suffix}`;
const proposalId = `vote-test-${suffix}`;
const workspaceRef = db.doc(`workspaces/${workspaceId}`);
const proposalRef = db.doc(`meetupProposals/${proposalId}`);
const memberRef = db.doc(`workspaces/${workspaceId}/members/host`);
const deadline = Timestamp.fromMillis(Date.now() + 60 * 60 * 1000);

try {
  await workspaceRef.set({ name: 'External vote test', type: 'meetup', ownerId: 'host' });
  await memberRef.set({ uid: 'host', role: 'owner' });
  await proposalRef.set({
    workspaceId, createdById: 'host', title: 'Vote test', status: 'OPEN', version: 1,
    responseDeadlineAt: deadline, startsAt: null, endsAt: null, timeZone: 'Asia/Seoul', location: null,
    eligibleMemberIds: ['host'], externalVoteLinkCount: 0,
  });
  await assert.rejects(createMeetupVoteLink(db, 'outsider', { workspaceId, proposalId }), { code: 'permission-denied' });

  const first = await createMeetupVoteLink(db, 'host', { workspaceId, proposalId });
  const second = await createMeetupVoteLink(db, 'host', { workspaceId, proposalId });
  const race = await Promise.allSettled([
    submitExternalMeetupVote(db, { token: first.token, choice: 'YES', respondentName: '게스트 A', respondentEmail: 'Guest@example.com' }),
    submitExternalMeetupVote(db, { token: second.token, choice: 'DECLINE', respondentName: '게스트 A', respondentEmail: ' guest@EXAMPLE.com ' }),
  ]);
  assert.equal(race.filter((item) => item.status === 'fulfilled').length, 1);
  assert.equal(race.filter((item) => item.status === 'rejected').length, 1);
  assert.equal((await proposalRef.collection('externalVotes').get()).size, 1);

  const revoked = await createMeetupVoteLink(db, 'host', { workspaceId, proposalId });
  await revokeMeetupVoteLink(db, 'host', { workspaceId, proposalId, linkId: revoked.linkId });
  await assert.rejects(submitExternalMeetupVote(db, { token: revoked.token, choice: 'YES', respondentName: '게스트 B', respondentEmail: 'b@example.com' }));

  const stale = await createMeetupVoteLink(db, 'host', { workspaceId, proposalId });
  await proposalRef.update({ version: 2 });
  await assert.rejects(submitExternalMeetupVote(db, { token: stale.token, choice: 'YES', respondentName: '게스트 C', respondentEmail: 'c@example.com' }));
  await assert.rejects(submitExternalMeetupVote(db, { token: first.token, choice: 'YES', respondentName: '게스트 A', respondentEmail: 'Guest@example.com' }));
  console.log('External vote membership, duplicate email, one-use links, revocation, and version invalidation passed.');
} finally {
  const links = await db.collection('meetupVoteLinks').where('proposalId', '==', proposalId).get();
  const votes = await proposalRef.collection('externalVotes').get();
  const respondents = await proposalRef.collection('externalRespondents').get();
  const batch = db.batch();
  [...links.docs, ...votes.docs, ...respondents.docs].forEach((item) => batch.delete(item.ref));
  batch.delete(proposalRef); batch.delete(memberRef); batch.delete(workspaceRef);
  await batch.commit();
  await deleteApp(app);
}
