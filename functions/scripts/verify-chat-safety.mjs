import assert from 'node:assert/strict';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { setMemberBlock, listMemberBlocks, createMessageReport, listMessageReports, resolveMessageReport } from '../lib/chatSafety.js';
import { openDirectMessage } from '../lib/directMessages.js';

assert.equal(process.env.GCLOUD_PROJECT, 'demo-taskgo');
const app = initializeApp({ projectId: 'demo-taskgo' }, 'chat-safety-test');
const db = getFirestore(app);
const [host, port] = process.env.FIRESTORE_EMULATOR_HOST.split(':');
const rules = await initializeTestEnvironment({ projectId: 'demo-taskgo', firestore: { host, port: Number(port) } });
try {
  await db.doc('workspaces/safety').set({ ownerId: 'owner', name: 'Safety' });
  for (const [uid, role] of [['owner', 'owner'], ['alice', 'member'], ['bob', 'member']]) {
    await db.doc(`workspaces/safety/members/${uid}`).set({ uid, role });
  }
  await db.doc('workspaces/elsewhere').set({ ownerId: 'outsider' });
  await db.doc('workspaces/elsewhere/members/outsider').set({ uid: 'outsider', role: 'owner' });
  await db.doc('dmRooms/safety-dm').set({ workspaceId: 'safety', participantIds: ['alice', 'bob'] });
  await db.doc('messages/safety-message').set({ workspaceId: 'safety', sourceType: 'dm', dmRoomId: 'safety-dm', senderId: 'bob', content: 'reported content', createdAt: Timestamp.now() });

  const reportRequest = { workspaceId: 'safety', messageId: 'safety-message', reason: 'abuse', content: 'forged' };
  await assert.rejects(createMessageReport(db, 'outsider', reportRequest), { code: 'permission-denied' });
  await assert.rejects(createMessageReport(db, 'owner', reportRequest), { code: 'permission-denied' });
  await assert.rejects(createMessageReport(db, 'bob', reportRequest), { code: 'invalid-argument' });
  await assert.rejects(createMessageReport(db, 'alice', { ...reportRequest, reason: 'invalid' }), { code: 'invalid-argument' });
  const report = await createMessageReport(db, 'alice', reportRequest);
  assert.equal(report.status, 'open');
  assert.deepEqual(await createMessageReport(db, 'alice', reportRequest), report);
  assert.equal((await db.doc(`messageReports/${report.reportId}`).get()).get('content'), 'reported content');
  await assert.rejects(listMessageReports(db, 'alice', { workspaceId: 'safety' }), { code: 'permission-denied' });
  const listed = await listMessageReports(db, 'owner', { workspaceId: 'safety' });
  assert.equal(listed.reports.length, 1);
  assert.equal(listed.reports[0].content, 'reported content');
  await assert.rejects(resolveMessageReport(db, 'alice', { reportId: report.reportId, action: 'reviewed' }), { code: 'permission-denied' });
  assert.equal((await resolveMessageReport(db, 'owner', { reportId: report.reportId, action: 'reviewed' })).status, 'reviewed');
  await assert.rejects(resolveMessageReport(db, 'owner', { reportId: report.reportId, action: 'dismissed' }), { code: 'failed-precondition' });

  await assert.rejects(setMemberBlock(db, 'alice', { workspaceId: 'safety', memberId: 'alice', blocked: true }), { code: 'invalid-argument' });
  await assert.rejects(setMemberBlock(db, 'outsider', { workspaceId: 'safety', memberId: 'bob', blocked: true }), { code: 'permission-denied' });
  await setMemberBlock(db, 'alice', { workspaceId: 'safety', memberId: 'bob', blocked: true });
  assert.deepEqual((await listMemberBlocks(db, 'alice', { workspaceId: 'safety' })).memberIds, ['bob']);
  await assert.rejects(listMemberBlocks(db, 'outsider', { workspaceId: 'safety' }), { code: 'permission-denied' });
  await assert.rejects(openDirectMessage(db, 'alice', { workspaceId: 'safety', memberId: 'bob' }), { code: 'permission-denied' });
  await assert.rejects(openDirectMessage(db, 'bob', { workspaceId: 'safety', memberId: 'alice' }), { code: 'permission-denied' });
  const aliceDb = rules.authenticatedContext('alice').firestore();
  const bobDb = rules.authenticatedContext('bob').firestore();
  await assertSucceeds(aliceDb.doc('userBlocks/alice/blocked/bob').get());
  await assertFails(bobDb.doc('userBlocks/alice/blocked/bob').get());
  await assertFails(aliceDb.doc('userBlocks/alice/blocked/bob').delete());
  await assertFails(aliceDb.doc(`messageReports/${report.reportId}`).get());
  await assertFails(rules.authenticatedContext('owner').firestore().doc(`messageReports/${report.reportId}`).get());
  await setMemberBlock(db, 'alice', { workspaceId: 'safety', memberId: 'bob', blocked: false });
  assert.deepEqual((await listMemberBlocks(db, 'alice', { workspaceId: 'safety' })).memberIds, []);
  assert.equal((await openDirectMessage(db, 'alice', { workspaceId: 'safety', memberId: 'bob' })).roomId, 'safety-dm');
  console.log('PASS: report access, owner review, block policy, and Firestore read/write rules.');
} finally {
  await rules.cleanup();
  await deleteApp(app);
}
