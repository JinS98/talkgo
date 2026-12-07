import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { deleteApp, initializeApp } from 'firebase-admin/app';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import { assertRuntimeFeature, setRuntimeControl } from '../lib/runtimeControls.js';
import { recommendMeetupLocations } from '../lib/meetupRecommendations.js';

assert.equal(process.env.GCLOUD_PROJECT, 'demo-taskgo');
const app = initializeApp({ projectId: 'demo-taskgo' }, 'incident-drill-test');
const db = getFirestore(app);
const suffix = Date.now().toString(36);
const actorId = `ops-${suffix}`;
const userId = `member-${suffix}`;
const workspaceId = `incident-${suffix}`;
const proposalId = `proposal-${suffix}`;
const proposalRef = db.doc(`meetupProposals/${proposalId}`);
const hash = (value) => createHash('sha256').update(value).digest('hex');
const now = Date.now();
const kst = new Date(now + 9 * 60 * 60 * 1000);
const dayKey = kst.toISOString().slice(0, 10).replaceAll('-', '');
const monthKey = dayKey.slice(0, 6);
const requestKey = hash(JSON.stringify([userId, workspaceId, proposalId, 1, [[userId, '서울역', 'WALK']]]));
const requestRef = db.doc(`meetupRecommendationRequests/${requestKey}`);
const usageRefs = [
  db.doc(`meetupProviderUsage/${dayKey}`), db.doc(`meetupProviderUsage/${monthKey}`),
  db.doc(`usageCounters/${dayKey}_meetup_user_${hash(userId)}`),
  db.doc(`usageCounters/${dayKey}_meetup_workspace_${hash(workspaceId)}`),
];
const usageBefore = await Promise.all(usageRefs.map((ref) => ref.get()));
const featureRef = db.doc('system/runtimeFlags');
const featureBefore = await featureRef.get();
let failFetchCount = 0;
let rotatedFetchCount = 0;

const failedProvider = async (input, init) => {
  failFetchCount += 1;
  assert.equal(new Headers(init?.headers).get('authorization'), 'KakaoAK old-test-key');
  if (new URL(input.toString()).pathname.endsWith('/search/keyword.json')) {
    return Response.json({ documents: [{ x: '127.0276', y: '37.4979' }] });
  }
  return new Response('temporary outage', { status: 503 });
};

const recoveredProvider = async (input, init) => {
  rotatedFetchCount += 1;
  assert.equal(new Headers(init?.headers).get('authorization'), 'KakaoAK rotated-test-key');
  if (new URL(input.toString()).pathname.endsWith('/search/keyword.json')) {
    return Response.json({ documents: [{ x: '127.0276', y: '37.4979' }] });
  }
  return Response.json({ documents: Array.from({ length: 9 }, (_, index) => ({
    id: `place-${index}`, place_name: `Place ${index}`, address_name: `Address ${index}`,
    place_url: `https://example.test/${index}`, category_group_code: 'CT1',
    x: String(127.0276 + index * 0.0001), y: String(37.4979 + index * 0.0001),
  })) });
};

try {
  await db.doc(`workspaces/${workspaceId}`).set({ type: 'meetup', name: 'Incident drill' });
  await db.doc(`workspaces/${workspaceId}/members/${userId}`).set({ uid: userId, role: 'member' });
  await db.doc(`meetupPrivatePreferences/${userId}`).set({ shareOriginForRecommendations: true, originArea: '서울역', transportMode: 'WALK' });
  await proposalRef.set({
    workspaceId, createdById: userId, eligibleMemberIds: [userId], title: 'Team gathering', description: null,
    status: 'OPEN', version: 1, startsAt: Timestamp.fromMillis(now + 3_600_000), endsAt: Timestamp.fromMillis(now + 7_200_000),
  });

  await setRuntimeControl(db, actorId, { feature: 'meetupRecommendations', enabled: false });
  await assert.rejects(assertRuntimeFeature(db, 'meetupRecommendations'), { code: 'unavailable' });
  await setRuntimeControl(db, actorId, { incidentMode: true });
  await assert.rejects(assertRuntimeFeature(db, 'externalVotes'), { code: 'unavailable' });
  await setRuntimeControl(db, actorId, { incidentMode: false });
  await setRuntimeControl(db, actorId, { feature: 'meetupRecommendations', enabled: true });
  await assertRuntimeFeature(db, 'meetupRecommendations');

  const input = { workspaceId, proposalId };
  await assert.rejects(recommendMeetupLocations(db, userId, input, 'old-test-key', failedProvider), { code: 'unavailable' });
  assert.equal(failFetchCount, 2, 'The provider failure should occur once for geocoding and once for category search.');
  await assert.rejects(recommendMeetupLocations(db, userId, input, 'old-test-key', failedProvider), { code: 'unavailable' });
  assert.equal(failFetchCount, 2, 'The failed request cache should prevent an immediate provider retry storm.');

  await requestRef.set({ expiresAt: 0 }, { merge: true });
  const recovered = await recommendMeetupLocations(db, userId, input, 'rotated-test-key', recoveredProvider);
  assert.equal(recovered.suggestions.length, 3);
  assert.equal(rotatedFetchCount, 2, 'The retry after recovery must use the rotated credential.');

  const audit = await db.collection('system/operationsAudit/events').where('actorId', '==', actorId).get();
  assert.equal(audit.size, 4, 'Every control change should have an audit event.');
  console.log('PASS: emergency stop/recovery, audit entries, provider failure backoff, and rotated key use.');
} finally {
  const audit = await db.collection('system/operationsAudit/events').where('actorId', '==', actorId).get();
  const batch = db.batch();
  audit.docs.forEach((item) => batch.delete(item.ref));
  batch.delete(db.doc(`workspaces/${workspaceId}`));
  batch.delete(db.doc(`workspaces/${workspaceId}/members/${userId}`));
  batch.delete(db.doc(`meetupPrivatePreferences/${userId}`));
  batch.delete(proposalRef);
  batch.delete(requestRef);
  for (const [index, ref] of usageRefs.entries()) {
    if (usageBefore[index].exists) batch.set(ref, usageBefore[index].data());
    else batch.delete(ref);
  }
  if (featureBefore.exists) batch.set(featureRef, featureBefore.data());
  else batch.delete(featureRef);
  await batch.commit();
  await deleteApp(app);
}
