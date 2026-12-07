import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { deleteApp, initializeApp } from 'firebase-admin/app';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import { generateMeetupSeriesOccurrences } from '../lib/meetupRecurrence.js';
import { recommendMeetupLocations } from '../lib/meetupRecommendations.js';
import { respondMeetupProposal } from '../lib/meetupModel.js';

assert.equal(process.env.GCLOUD_PROJECT, 'demo-taskgo');
const app = initializeApp({ projectId: 'demo-taskgo' }, 'operations-idempotency-test');
const db = getFirestore(app);
const suffix = Date.now().toString(36);
const workspaceId = `idempotency-${suffix}`;
const proposalId = `idempotency-${suffix}`;
const voteProposalId = `vote-idempotency-${suffix}`;
const seriesId = `idempotency-${suffix}`;
const userIds = Array.from({ length: 10 }, (_, index) => `member-${suffix}-${index}`);
const recommendationIds = userIds.map((uid) => `recommendation-${uid}`);
const now = new Date();
const nowTimestamp = Timestamp.fromDate(now);
const proposalRef = db.doc(`meetupProposals/${proposalId}`);
const voteProposalRef = db.doc(`meetupProposals/${voteProposalId}`);
const seriesRef = db.doc(`meetupSeries/${seriesId}`);
const hash = (value) => createHash('sha256').update(value).digest('hex');
const kstNow = new Date(now.getTime() + 9 * 60 * 60 * 1000);
const dayKey = kstNow.toISOString().slice(0, 10).replaceAll('-', '');
const monthKey = dayKey.slice(0, 6);
const workspaceHash = hash(workspaceId);
const categoryCode = 'FD6';
let fetchCount = 0;

const fakeFetch = async (request) => {
  fetchCount += 1;
  const url = new URL(request.toString());
  if (url.pathname.endsWith('/search/keyword.json')) {
    return Response.json({ documents: [{ x: '127.0276', y: '37.4979' }] });
  }
  if (url.pathname.endsWith('/search/category.json')) {
    const documents = Array.from({ length: 9 }, (_, index) => ({
      id: `place-${index}`, place_name: `추천 장소 ${index}`, address_name: `서울 ${index}`,
      place_url: `https://example.test/${index}`, category_group_code: categoryCode,
      x: String(127.0276 + index * 0.0001), y: String(37.4979 + index * 0.0001),
    }));
    return Response.json({ documents });
  }
  if (url.pathname.endsWith('/routing/publictraffic')) {
    return Response.json({ status: 'OK', routes: [{ properties: { totalTime: 600 } }] });
  }
  throw new Error(`Unexpected mocked provider URL: ${url.pathname}`);
};

function seriesFixture() {
  const localNow = new Date(now.getTime() + 9 * 60 * 60 * 1000);
  const daysSinceMonday = (localNow.getUTCDay() + 6) % 7;
  const anchorLocal = new Date(Date.UTC(localNow.getUTCFullYear(), localNow.getUTCMonth(), localNow.getUTCDate() - daysSinceMonday - 14, 18, 0));
  const startsAt = Timestamp.fromDate(new Date(anchorLocal.getTime() - 9 * 60 * 60 * 1000));
  const endsAt = Timestamp.fromMillis(startsAt.toMillis() + 60 * 60 * 1000);
  return { startsAt, endsAt, recurrence: { frequency: 'WEEKLY', weekdays: [1], until: null, count: 5, skipHolidays: false } };
}

try {
  await db.doc(`workspaces/${workspaceId}`).set({ type: 'meetup', name: 'Idempotency test' });
  for (const uid of userIds) {
    await db.doc(`workspaces/${workspaceId}/members/${uid}`).set({ uid, role: 'member' });
    await db.doc(`meetupPrivatePreferences/${uid}`).set({ shareOriginForRecommendations: true, originArea: '서울역', transportMode: 'TRANSIT' });
  }
  const proposalStart = Timestamp.fromMillis(now.getTime() + 2 * 60 * 60 * 1000);
  await proposalRef.set({
    workspaceId, createdById: userIds[0], eligibleMemberIds: userIds, title: '저녁 식사', description: '팀 식사',
    status: 'OPEN', version: 1, startsAt: proposalStart, endsAt: Timestamp.fromMillis(proposalStart.toMillis() + 60 * 60 * 1000),
  });
  await voteProposalRef.set({
    workspaceId, createdById: userIds[0], eligibleMemberIds: userIds.slice(0, 2), title: '확정 경합', description: null,
    status: 'OPEN', version: 1, startsAt: proposalStart, endsAt: Timestamp.fromMillis(proposalStart.toMillis() + 60 * 60 * 1000),
    responseDeadlineAt: Timestamp.fromMillis(now.getTime() + 60 * 60 * 1000), timeZone: 'Asia/Seoul', location: null,
    voteCounts: { yes: 0, changeRequest: 0, decline: 0 },
  });
  for (const [index, uid] of userIds.entries()) {
    const startsAt = Timestamp.fromMillis(now.getTime() + 2 * 60 * 60 * 1000);
    await db.doc(`meetupProposals/${recommendationIds[index]}`).set({
      workspaceId, createdById: uid, eligibleMemberIds: [uid], title: '저녁 식사', description: '팀 식사',
      status: 'OPEN', version: 1, startsAt, endsAt: Timestamp.fromMillis(startsAt.toMillis() + 60 * 60 * 1000),
    });
  }

  const repeat = seriesFixture();
  const initialEvent = {
    workspaceId, proposalId, proposalVersion: 1, participantIds: userIds, title: '반복 모임',
    startsAt: repeat.startsAt, endsAt: repeat.endsAt, timeZone: 'Asia/Seoul', location: null,
    status: 'CONFIRMED', createdAt: nowTimestamp, updatedAt: nowTimestamp, seriesId, occurrenceNumber: 1,
  };
  await db.doc(`meetupEvents/${seriesId}_1`).set(initialEvent);
  await seriesRef.set({
    workspaceId, proposalId, participantIds: userIds, title: '반복 모임', location: null,
    startsAt: repeat.startsAt, endsAt: repeat.endsAt, timeZone: 'Asia/Seoul', recurrence: repeat.recurrence,
    generatedThrough: 1, revision: 1, status: 'ACTIVE', createdAt: nowTimestamp, updatedAt: nowTimestamp,
  });
  const concurrentRuns = await Promise.all([generateMeetupSeriesOccurrences(db, now), generateMeetupSeriesOccurrences(db, now), generateMeetupSeriesOccurrences(db, now)]);
  const created = concurrentRuns.reduce((total, result) => total + result.occurrencesCreated, 0);
  assert.equal(created, 4, 'Concurrent generation should create each remaining occurrence exactly once.');
  const events = await db.collection('meetupEvents').where('seriesId', '==', seriesId).get();
  const occurrenceNumbers = events.docs.map((item) => item.get('occurrenceNumber')).sort((left, right) => left - right);
  assert.deepEqual(occurrenceNumbers, [1, 2, 3, 4, 5]);
  assert.equal((await generateMeetupSeriesOccurrences(db, now)).occurrencesCreated, 0, 'Retrying an already completed sweep must not create events.');

  await respondMeetupProposal(db, userIds[0], { workspaceId, proposalId: voteProposalId, proposalVersion: 1, choice: 'YES' });
  const finalVotes = await Promise.allSettled(Array.from({ length: 5 }, () => respondMeetupProposal(db, userIds[1], { workspaceId, proposalId: voteProposalId, proposalVersion: 1, choice: 'YES' })));
  assert.equal(finalVotes.filter((result) => result.status === 'fulfilled').length, 1);
  const confirmed = await voteProposalRef.get();
  assert.equal(confirmed.get('status'), 'CONFIRMED');
  assert.equal(confirmed.get('voteCounts.yes'), 2);
  assert.equal((await db.collection('meetupEvents').where('proposalId', '==', voteProposalId).get()).size, 1);
  await assert.rejects(respondMeetupProposal(db, userIds[1], { workspaceId, proposalId: voteProposalId, proposalVersion: 1, choice: 'YES' }), { code: 'failed-precondition' });

  const calls = userIds.flatMap((uid, index) => Array.from({ length: index === 0 ? 3 : 1 }, () =>
    recommendMeetupLocations(db, uid, { workspaceId, proposalId: recommendationIds[index] }, 'test-key', fakeFetch)));
  const results = await Promise.allSettled(calls);
  if (!results.some((result) => result.status === 'fulfilled')) console.error(results.map((result) => result.status === 'rejected' ? `${result.reason.code}: ${result.reason.message}` : 'fulfilled'));
  const fulfilled = results.filter((result) => result.status === 'fulfilled').length;
  assert.ok(fulfilled >= 9 && fulfilled <= 11, 'Duplicate callers may receive the one cached result after it is ready.');
  assert.equal(results.filter((result) => result.status === 'rejected' && result.reason.code === 'resource-exhausted').length, 1, 'The over-budget recommendation must be stopped before provider calls.');
  const callsAfterReservation = fetchCount;
  assert.equal(callsAfterReservation, 45, 'Only the nine reserved recommendations may call the mocked provider.');
  const cached = await recommendMeetupLocations(db, userIds[0], { workspaceId, proposalId: recommendationIds[0] }, 'test-key', fakeFetch);
  assert.equal(cached.suggestions.length, 3);
  assert.equal(fetchCount, callsAfterReservation, 'A retry of a completed recommendation must reuse its cached result.');
  console.log('PASS: review model is covered separately; recurrence and provider reservation/idempotency races passed.');
} finally {
  const eventDocs = await db.collection('meetupEvents').where('seriesId', '==', seriesId).get();
  const confirmationEvents = await db.collection('meetupEvents').where('proposalId', '==', voteProposalId).get();
  const voteDocs = await voteProposalRef.collection('votes').get();
  const originSnapshots = await Promise.all(userIds.map((uid) => db.doc(`meetupPrivatePreferences/${uid}`).get()));
  const consentedOrigins = originSnapshots.map((snapshot) => {
    const uid = snapshot.id;
    const preferences = snapshot.data();
    return [uid, preferences?.dayOfOriginArea?.trim() || preferences?.originArea?.trim(), preferences?.dayOfTransportMode ?? preferences?.transportMode];
  }).sort(([left], [right]) => left.localeCompare(right));
  const deleteBatch = db.batch();
  [...eventDocs.docs, ...confirmationEvents.docs, ...voteDocs.docs].forEach((item) => deleteBatch.delete(item.ref));
  deleteBatch.delete(seriesRef); deleteBatch.delete(proposalRef); deleteBatch.delete(voteProposalRef); deleteBatch.delete(db.doc(`workspaces/${workspaceId}`));
  for (const recommendationId of recommendationIds) deleteBatch.delete(db.doc(`meetupProposals/${recommendationId}`));
  for (const uid of userIds) {
    deleteBatch.delete(db.doc(`workspaces/${workspaceId}/members/${uid}`));
    deleteBatch.delete(db.doc(`meetupPrivatePreferences/${uid}`));
    deleteBatch.delete(db.doc(`usageCounters/${dayKey}_meetup_user_${hash(uid)}`));
    const requestKey = hash(JSON.stringify([uid, workspaceId, recommendationIds[userIds.indexOf(uid)], 1, consentedOrigins]));
    deleteBatch.delete(db.doc(`meetupRecommendationRequests/${requestKey}`));
  }
  deleteBatch.delete(db.doc(`usageCounters/${dayKey}_meetup_workspace_${workspaceHash}`));
  deleteBatch.delete(db.doc(`meetupProviderUsage/${dayKey}`));
  deleteBatch.delete(db.doc(`meetupProviderUsage/${monthKey}`));
  await deleteBatch.commit();
  await deleteApp(app);
}
