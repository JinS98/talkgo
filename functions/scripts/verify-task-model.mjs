import assert from 'node:assert/strict';
import { initializeApp as initializeAdminApp, deleteApp as deleteAdminApp } from 'firebase-admin/app';
import { getAuth as getAdminAuth } from 'firebase-admin/auth';
import { getFirestore as getAdminFirestore, Timestamp } from 'firebase-admin/firestore';
import { initializeApp, deleteApp } from 'firebase/app';
import { connectAuthEmulator, getAuth, signInWithEmailAndPassword } from 'firebase/auth';
import { collection, connectFirestoreEmulator, doc, getDoc, getDocs, getFirestore, query, setDoc, where } from 'firebase/firestore';
import { connectFunctionsEmulator, getFunctions, httpsCallable } from 'firebase/functions';
import { openAiTaskCandidates, suggestTaskFromMessage } from '../lib/taskSuggestions.js';
import { calculateReviewDeadline } from '../lib/reviewDeadline.js';

assert.equal(process.env.GCLOUD_PROJECT, 'demo-taskgo');
const projectId = 'demo-taskgo';
const authPort = Number(process.env.TALKGO_AUTH_EMULATOR_PORT ?? 9099);
const firestorePort = Number(process.env.TALKGO_FIRESTORE_EMULATOR_PORT ?? 8080);
const functionsPort = Number(process.env.TALKGO_FUNCTIONS_EMULATOR_PORT ?? 5001);
const admin = initializeAdminApp({ projectId }, 'task-model-test');
const adminDb = getAdminFirestore(admin);
const apps = [];

async function account(name) {
  const email = `${name}@example.com`;
  const password = 'StrongPass123!';
  const user = await getAdminAuth(admin).createUser({ email, password, emailVerified: false });
  const app = initializeApp({ apiKey: 'demo-taskgo-key', authDomain: 'demo-taskgo.firebaseapp.com', projectId, appId: 'demo-taskgo-web' }, name);
  apps.push(app);
  const auth = getAuth(app);
  connectAuthEmulator(auth, `http://127.0.0.1:${authPort}`, { disableWarnings: true });
  await signInWithEmailAndPassword(auth, email, password);
  const db = getFirestore(app);
  connectFirestoreEmulator(db, '127.0.0.1', firestorePort);
  const functions = getFunctions(app, 'asia-northeast3');
  connectFunctionsEmulator(functions, '127.0.0.1', functionsPort);
  return { user, db, create: (data) => httpsCallable(functions, 'createTask')(data), suggest: (data) => httpsCallable(functions, 'suggestTask')(data), respond: (data) => httpsCallable(functions, 'respondTask')(data) };
}

async function rejected(promise, code) {
  await assert.rejects(promise, (error) => error.code === `functions/${code}`);
}

try {
  const owner = await account('task-owner');
  const member = await account('task-member');
  const assignee = await account('task-assignee');
  const outsider = await account('task-outsider');
  const nonMember = await account('task-nonmember');
  const workspaceId = 'task-team';
  const batch = adminDb.batch();
  batch.set(adminDb.doc(`workspaces/${workspaceId}`), { name: 'Task Team', ownerId: owner.user.uid });
  for (const participant of [owner, member, assignee]) {
    batch.set(adminDb.doc(`workspaces/${workspaceId}/members/${participant.user.uid}`), { uid: participant.user.uid, role: 'member' });
  }
  batch.set(adminDb.doc('workspaces/other-team'), { name: 'Other Team', ownerId: outsider.user.uid });
  batch.set(adminDb.doc(`workspaces/other-team/members/${outsider.user.uid}`), { uid: outsider.user.uid, role: 'owner' });
  for (const [id, type] of [['typed-work', 'work'], ['typed-meetup', 'meetup'], ['typed-invalid', null]]) {
    batch.set(adminDb.doc(`workspaces/${id}`), { name: id, ownerId: owner.user.uid, type });
    batch.set(adminDb.doc(`workspaces/${id}/members/${owner.user.uid}`), { uid: owner.user.uid, role: 'owner' });
    batch.set(adminDb.doc(`workspaces/${id}/members/${assignee.user.uid}`), { uid: assignee.user.uid, role: 'member' });
    batch.set(adminDb.doc(`channels/${id}`), { workspaceId: id, name: 'General' });
    batch.set(adminDb.doc(`messages/${id}-source`), { workspaceId: id, sourceType: 'channel', channelId: id, senderId: owner.user.uid, clientMessageId: `${id}-client`, content: 'Source text', createdAt: Timestamp.now() });
  }
  batch.set(adminDb.doc('channels/task-general'), { workspaceId, name: 'General' });
  batch.set(adminDb.doc('dmRooms/task-private'), { workspaceId, participantIds: [member.user.uid, assignee.user.uid] });
  batch.set(adminDb.doc('messages/task-channel-source'), {
    workspaceId, sourceType: 'channel', channelId: 'task-general', senderId: owner.user.uid,
    clientMessageId: 'task-channel-client', content: 'Channel original text', createdAt: Timestamp.now(),
  });
  batch.set(adminDb.doc('messages/task-dm-source'), {
    workspaceId, sourceType: 'dm', dmRoomId: 'task-private', senderId: member.user.uid,
    clientMessageId: 'task-dm-client', content: 'Private original text', createdAt: Timestamp.now(),
  });
  batch.set(adminDb.doc('messages/task-foreign-source'), {
    workspaceId: 'other-team', sourceType: 'channel', channelId: 'foreign', senderId: outsider.user.uid,
    clientMessageId: 'task-foreign-client', content: 'Foreign text', createdAt: Timestamp.now(),
  });
  batch.set(adminDb.doc('workspaceDocuments/task-ready-document'), { documentId: 'task-ready-document', workspaceId, uploaderId: owner.user.uid, status: 'READY', contentType: 'text/plain', size: 18 });
  batch.set(adminDb.doc('workspaceDocuments/task-pending-document'), { documentId: 'task-pending-document', workspaceId, uploaderId: owner.user.uid, status: 'PENDING', contentType: 'text/plain', size: 18 });
  await batch.commit();

  const dueDate = new Date(Date.now() + 86400000).toISOString();
  const input = { workspaceId, sourceMessageId: 'task-channel-source', title: '  모델 검증 업무  ', description: '  검토 메모  ', assigneeId: assignee.user.uid, dueDate, reviewRequired: false };
  await rejected(outsider.create(input), 'permission-denied');
  await rejected(nonMember.create(input), 'permission-denied');
  await rejected(owner.create({ ...input, requesterId: outsider.user.uid }), 'failed-precondition');
  await rejected(owner.create({ ...input, requesterId: 'bad/id' }), 'invalid-argument');
  await rejected(owner.create({ ...input, status: 'DONE' }), 'invalid-argument');
  await rejected(owner.create({ ...input, assigneeId: outsider.user.uid }), 'failed-precondition');
  await rejected(owner.create({ ...input, dueDate: new Date(Date.now() - 60000).toISOString() }), 'invalid-argument');
  await rejected(owner.create({ ...input, dueDate: 'tomorrow' }), 'invalid-argument');
  await rejected(owner.create({ ...input, reviewRequired: true }), 'invalid-argument');
  await rejected(owner.create({ ...input, reviewWorkingDays: 2 }), 'invalid-argument');
  await rejected(owner.create({ ...input, estimatedMinutes: 17 }), 'invalid-argument');
  await rejected(owner.create({ ...input, description: '가'.repeat(2001) }), 'invalid-argument');
  await rejected(owner.create({ ...input, sourceMessageId: 'task-foreign-source' }), 'permission-denied');
  await rejected(owner.create({ ...input, sourceMessageId: 'task-dm-source' }), 'permission-denied');
  await rejected(member.create({ ...input, sourceMessageId: undefined, sourceDocumentId: 'task-pending-document' }), 'permission-denied');
  await rejected(outsider.create({ ...input, sourceMessageId: undefined, sourceDocumentId: 'task-ready-document' }), 'permission-denied');

  const documentTaskId = (await owner.create({ ...input, sourceMessageId: undefined, sourceDocumentId: 'task-ready-document', title: '문서에서 만든 업무' })).data.taskId;
  const documentTask = await adminDb.doc(`tasks/${documentTaskId}`).get();
  assert.equal(documentTask.get('sourceType'), 'document');
  assert.equal(documentTask.get('sourceDocumentId'), 'task-ready-document');
  assert.equal(documentTask.get('sourceMessageId'), 'task-ready-document');
  assert.equal((await getDoc(doc(owner.db, 'tasks', documentTaskId))).data().sourceType, 'document');

  const channelTaskId = (await owner.create(input)).data.taskId;
  const channelTask = await adminDb.doc(`tasks/${channelTaskId}`).get();
  assert.equal(channelTask.get('requesterId'), owner.user.uid);
  assert.equal(channelTask.get('createdById'), owner.user.uid);
  assert.equal(channelTask.get('assigneeId'), assignee.user.uid);
  assert.equal(channelTask.get('title'), '모델 검증 업무');
  assert.equal(channelTask.get('description'), '검토 메모');
  assert.equal(channelTask.get('status'), 'REQUESTED');
  assert.equal(channelTask.get('sourceType'), 'channel');
  assert.equal(channelTask.get('sourceMessageId'), 'task-channel-source');
  assert.equal(channelTask.get('dueDate').toDate().toISOString(), dueDate);
  assert.equal(channelTask.get('reviewRequired'), false);
  assert.equal(channelTask.get('reviewWorkingDays'), null);
  assert.equal(channelTask.get('reviewCycle'), 0);
  assert.equal(channelTask.get('reviewSubmittedAt'), null);
  assert.equal(channelTask.get('reviewDeadlineAt'), null);
  assert.equal(channelTask.get('proposedDueDate'), null);
  assert.equal(channelTask.get('completionReason'), null);
  assert.ok(channelTask.get('createdAt') instanceof Timestamp);
  assert.ok(channelTask.get('updatedAt') instanceof Timestamp);
  assert.equal('content' in channelTask.data(), false);
  assert.equal('dmRoomId' in channelTask.data(), false);

  const dmTaskId = (await member.create({ ...input, sourceMessageId: 'task-dm-source', title: 'DM에서 만든 공개 업무', description: null, reviewRequired: true, reviewWorkingDays: 2, estimatedMinutes: 90 })).data.taskId;
  const dmTask = await adminDb.doc(`tasks/${dmTaskId}`).get();
  assert.equal(dmTask.get('requesterId'), member.user.uid);
  assert.equal(dmTask.get('sourceType'), 'dm');
  assert.equal(dmTask.get('reviewRequired'), true);
  assert.equal(dmTask.get('reviewWorkingDays'), 2);
  assert.equal(dmTask.get('reviewSubmittedAt'), null);
  assert.equal(dmTask.get('estimatedMinutes'), 90);
  assert.equal(dmTask.get('description'), null);
  assert.equal('content' in dmTask.data(), false);
  assert.equal('dmRoomId' in dmTask.data(), false);
  assert.equal((await getDoc(doc(owner.db, 'tasks', dmTaskId))).data().title, 'DM에서 만든 공개 업무');
  await assert.rejects(getDoc(doc(owner.db, 'messages', 'task-dm-source')), (error) => error.code === 'permission-denied');
  await assert.rejects(getDoc(doc(outsider.db, 'tasks', dmTaskId)), (error) => error.code === 'permission-denied');
  await assert.rejects(setDoc(doc(owner.db, 'tasks', 'forged'), { workspaceId, title: 'forged' }), (error) => error.code === 'permission-denied');
  assert.equal((await adminDb.collection('tasks').get()).size, 3);
  await rejected(owner.create({ ...input, workspaceId: 'typed-meetup', sourceMessageId: 'typed-meetup-source' }), 'failed-precondition');
  await rejected(owner.create({ ...input, workspaceId: 'typed-invalid', sourceMessageId: 'typed-invalid-source' }), 'failed-precondition');
  await rejected(owner.suggest({ workspaceId: 'typed-meetup', sourceMessageId: 'typed-meetup-source' }), 'failed-precondition');
  await rejected(owner.suggest({ workspaceId: 'typed-invalid', sourceMessageId: 'typed-invalid-source' }), 'failed-precondition');

  const channelSource = { workspaceId, sourceMessageId: 'task-channel-source' };
  const dmSource = { workspaceId, sourceMessageId: 'task-dm-source' };
  await rejected(outsider.suggest(channelSource), 'permission-denied');
  await rejected(owner.suggest(dmSource), 'permission-denied');
  await rejected(nonMember.suggest(channelSource), 'permission-denied');
  await rejected(member.suggest({ ...dmSource, arbitrary: true }), 'invalid-argument');
  await rejected(owner.suggest({ workspaceId, sourceMessageId: 'task-foreign-source' }), 'permission-denied');
  const suggestion = (await member.suggest(dmSource)).data;
  assert.equal(suggestion.demo, true);
  assert.equal(suggestion.candidates[0].title, 'Private original text');
  assert.equal((await adminDb.collection('tasks').get()).size, 3, 'A suggestion must never create a task');
  assert.ok((await owner.create({ ...input, workspaceId: 'typed-work', sourceMessageId: 'typed-work-source' })).data.taskId);

  const sourceTime = (await adminDb.doc('messages/task-dm-source').get()).get('createdAt').toMillis();
  const contextBatch = adminDb.batch();
  for (let index = 0; index < 10; index++) contextBatch.set(adminDb.doc(`messages/task-dm-earlier-${index}`), {
    workspaceId, sourceType: 'dm', dmRoomId: 'task-private', senderId: assignee.user.uid,
    content: `Earlier private context ${index}`, createdAt: Timestamp.fromMillis(sourceTime - 10000 + index),
  });
  contextBatch.set(adminDb.doc('dmRooms/task-other-private'), { workspaceId, participantIds: [owner.user.uid, assignee.user.uid] });
  contextBatch.set(adminDb.doc('messages/task-other-dm'), {
    workspaceId, sourceType: 'dm', dmRoomId: 'task-other-private', senderId: owner.user.uid,
    content: 'OTHER DM MUST NOT LEAK', createdAt: Timestamp.fromMillis(sourceTime - 1),
  });
  await contextBatch.commit();
  let capturedContext;
  await suggestTaskFromMessage(adminDb, member.user.uid, dmSource, async (context) => {
    capturedContext = context;
    return [{ title: '검증 후보', reason: '선택 메시지 확인' }];
  });
  assert.deepEqual(capturedContext, { content: 'Private original text' }, 'Only the selected message may reach the generator');
  let generatorCalls = 0;
  const aiGenerator = async (context) => {
    generatorCalls++;
    assert.deepEqual(context, { content: 'Private original text' });
    return [{ title: '비공개 후속 업무', reason: '선택 메시지' }];
  };
  const firstAi = await suggestTaskFromMessage(adminDb, member.user.uid, dmSource, aiGenerator, false, 'test-model');
  const cachedAi = await suggestTaskFromMessage(adminDb, member.user.uid, dmSource, aiGenerator, false, 'test-model');
  assert.deepEqual(cachedAi, firstAi);
  assert.equal(generatorCalls, 1, 'Repeated AI requests should reuse the cached result');
  assert.equal((await adminDb.doc(`aiUsage/${member.user.uid}_${new Date().toISOString().slice(0, 10)}`).get()).get('count'), 2, 'Only non-demo, uncached calls consume quota');
  await adminDb.doc(`aiUsage/${member.user.uid}_${new Date().toISOString().slice(0, 10)}`).update({ count: 10 });
  assert.deepEqual(await suggestTaskFromMessage(adminDb, member.user.uid, dmSource, aiGenerator, false, 'test-model'), firstAi, 'Cached results remain available after quota exhaustion');
  await assert.rejects(suggestTaskFromMessage(adminDb, member.user.uid, dmSource, aiGenerator, false, 'another-model'), (error) => error.code === 'resource-exhausted');
  await adminDb.doc(`aiUsage/${member.user.uid}_${new Date().toISOString().slice(0, 10)}`).update({ count: 2 });
  await rejected(owner.suggest(dmSource), 'permission-denied');
  await assert.rejects(suggestTaskFromMessage(adminDb, member.user.uid, dmSource, async () => { throw Error('provider down'); }, false, 'broken-model'), (error) => error.code === 'unavailable');
  assert.equal((await adminDb.collection('tasks').get()).size, 4, 'AI failure must not create a task');

  let sentRequest;
  const sampleContext = { content: '보고서 작성 부탁해요' };
  const sampleCandidates = [{ title: '보고서 작성', reason: '명시된 요청' }, { title: '보고서 검토', reason: '완료 후 확인' }];
  const candidates = await openAiTaskCandidates(sampleContext, 'test-key', 'gpt-4.1-mini', async (url, init) => {
    sentRequest = { url, init };
    return new Response(JSON.stringify({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify({ candidates: sampleCandidates }) }] }] }), { status: 200 });
  });
  assert.deepEqual(candidates, sampleCandidates);
  assert.equal(sentRequest.url, 'https://api.openai.com/v1/responses');
  assert.equal(sentRequest.init.headers.Authorization, 'Bearer test-key');
  const sentBody = JSON.parse(sentRequest.init.body);
  assert.equal(sentBody.store, false);
  assert.equal(sentBody.model, 'gpt-4.1-mini');
  assert.equal(sentBody.max_output_tokens, 500);
  assert.equal(sentBody.input, sampleContext.content);
  assert.equal(sentBody.text.format.type, 'json_schema');
  assert.equal(sentBody.text.format.strict, true);
  await assert.rejects(openAiTaskCandidates(sampleContext, 'test-key', 'gpt-4.1-mini', async () => new Response(JSON.stringify({ status: 'incomplete' }), { status: 200 })));
  await assert.rejects(openAiTaskCandidates(sampleContext, 'test-key', 'gpt-4.1-mini', async () => new Response(JSON.stringify({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify({ candidates: [sampleCandidates[0], sampleCandidates[0]] }) }] }] }), { status: 200 })));
  await assert.rejects(openAiTaskCandidates(sampleContext, 'test-key', 'gpt-4.1-mini', async () => new Response('rate limited', { status: 429 })));

  const channelResponse = { taskId: channelTaskId, action: 'accept' };
  await rejected(owner.respond(channelResponse), 'permission-denied');
  await rejected(outsider.respond(channelResponse), 'permission-denied');
  await rejected(nonMember.respond(channelResponse), 'permission-denied');
  await rejected(assignee.respond({ ...channelResponse, status: 'DONE' }), 'invalid-argument');
  await rejected(assignee.respond({ taskId: channelTaskId, action: 'proposeDueDate', proposedDueDate: 'tomorrow' }), 'invalid-argument');
  const laterDue = new Date(Date.now() + 2 * 86400000).toISOString();
  await assignee.respond({ taskId: channelTaskId, action: 'proposeDueDate', proposedDueDate: laterDue });
  let proposedTask = await adminDb.doc(`tasks/${channelTaskId}`).get();
  assert.equal(proposedTask.get('status'), 'REQUESTED');
  assert.equal(proposedTask.get('dueDate').toDate().toISOString(), dueDate, 'A proposed date must not replace the confirmed date.');
  assert.equal(proposedTask.get('proposedDueDate').toDate().toISOString(), laterDue);
  await rejected(assignee.respond(channelResponse), 'failed-precondition');
  await rejected(member.respond({ taskId: channelTaskId, action: 'approveDueDate' }), 'permission-denied');
  await owner.respond({ taskId: channelTaskId, action: 'approveDueDate' });
  proposedTask = await adminDb.doc(`tasks/${channelTaskId}`).get();
  assert.equal(proposedTask.get('dueDate').toDate().toISOString(), laterDue);
  assert.equal(proposedTask.get('proposedDueDate'), null);
  const concurrent = await Promise.allSettled([assignee.respond(channelResponse), assignee.respond(channelResponse)]);
  assert.equal(concurrent.filter((result) => result.status === 'fulfilled').length, 1);
  assert.equal(concurrent.filter((result) => result.status === 'rejected' && result.reason.code === 'functions/failed-precondition').length, 1);
  assert.equal((await adminDb.doc(`tasks/${channelTaskId}`).get()).get('status'), 'ACCEPTED');
  await rejected(assignee.respond({ taskId: channelTaskId, action: 'decline' }), 'failed-precondition');
  await rejected(owner.respond({ taskId: channelTaskId, action: 'startProgress' }), 'permission-denied');
  await rejected(assignee.respond({ taskId: channelTaskId, action: 'startProgress', proposedDueDate: laterDue }), 'invalid-argument');
  const starts = await Promise.allSettled([
    assignee.respond({ taskId: channelTaskId, action: 'startProgress' }),
    assignee.respond({ taskId: channelTaskId, action: 'startProgress' }),
  ]);
  assert.equal(starts.filter((result) => result.status === 'fulfilled').length, 1);
  assert.equal(starts.filter((result) => result.status === 'rejected' && result.reason.code === 'functions/failed-precondition').length, 1);
  assert.equal((await adminDb.doc(`tasks/${channelTaskId}`).get()).get('status'), 'IN_PROGRESS');
  const progressDue = new Date(Date.now() + 3 * 86400000).toISOString();
  await assignee.respond({ taskId: channelTaskId, action: 'proposeDueDate', proposedDueDate: progressDue });
  await rejected(assignee.respond({ taskId: channelTaskId, action: 'approveDueDate' }), 'permission-denied');
  await owner.respond({ taskId: channelTaskId, action: 'rejectDueDate' });
  let inProgressTask = await adminDb.doc(`tasks/${channelTaskId}`).get();
  assert.equal(inProgressTask.get('status'), 'IN_PROGRESS');
  assert.equal(inProgressTask.get('dueDate').toDate().toISOString(), laterDue);
  assert.equal(inProgressTask.get('proposedDueDate'), null);
  await assignee.respond({ taskId: channelTaskId, action: 'proposeDueDate', proposedDueDate: progressDue });
  inProgressTask = await adminDb.doc(`tasks/${channelTaskId}`).get();
  assert.equal(inProgressTask.get('dueDate').toDate().toISOString(), laterDue);
  await owner.respond({ taskId: channelTaskId, action: 'approveDueDate' });
  inProgressTask = await adminDb.doc(`tasks/${channelTaskId}`).get();
  assert.equal(inProgressTask.get('status'), 'IN_PROGRESS', 'Deadline approval must preserve progress status.');
  assert.equal(inProgressTask.get('dueDate').toDate().toISOString(), progressDue);
  assert.equal(inProgressTask.get('proposedDueDate'), null);
  const history = await getDocs(query(collection(owner.db, 'taskEvents'), where('taskId', '==', channelTaskId)));
  assert.equal(history.size, 8);
  assert.equal(history.docs.filter((event) => event.get('action') === 'startProgress').length, 1);
  assert.equal(history.docs.find((event) => event.get('action') === 'approveDueDate' && event.get('metadata.dueDate') === progressDue)?.get('metadata.previousDueDate'), laterDue);
  await assert.rejects(getDocs(query(collection(outsider.db, 'taskEvents'), where('taskId', '==', channelTaskId))), (error) => error.code === 'permission-denied');

  await assignee.respond({ taskId: dmTaskId, action: 'proposeDueDate', proposedDueDate: laterDue });
  await rejected(assignee.respond({ taskId: dmTaskId, action: 'rejectDueDate' }), 'permission-denied');
  await member.respond({ taskId: dmTaskId, action: 'rejectDueDate' });
  assert.equal((await adminDb.doc(`tasks/${dmTaskId}`).get()).get('proposedDueDate'), null);
  await assignee.respond({ taskId: dmTaskId, action: 'decline' });
  assert.equal((await adminDb.doc(`tasks/${dmTaskId}`).get()).get('status'), 'DECLINED');
  const staleTaskId = (await owner.create({ ...input, title: '마감이 지난 요청 복구' })).data.taskId;
  await adminDb.doc(`tasks/${staleTaskId}`).update({ dueDate: Timestamp.fromMillis(Date.now() - 60000) });
  await rejected(assignee.respond({ taskId: staleTaskId, action: 'accept' }), 'failed-precondition');
  await assignee.respond({ taskId: staleTaskId, action: 'proposeDueDate', proposedDueDate: laterDue });
  await owner.respond({ taskId: staleTaskId, action: 'approveDueDate' });
  await assignee.respond({ taskId: staleTaskId, action: 'accept' });
  assert.equal((await adminDb.doc(`tasks/${staleTaskId}`).get()).get('status'), 'ACCEPTED');
  await assignee.respond({ taskId: staleTaskId, action: 'proposeDueDate', proposedDueDate: progressDue });
  await owner.respond({ taskId: staleTaskId, action: 'approveDueDate' });
  const acceptedTask = await adminDb.doc(`tasks/${staleTaskId}`).get();
  assert.equal(acceptedTask.get('status'), 'ACCEPTED');
  assert.equal(acceptedTask.get('dueDate').toDate().toISOString(), progressDue);
  await rejected(assignee.respond({ taskId: channelTaskId, action: 'submitForReview' }), 'failed-precondition');

  const reviewTaskId = (await owner.create({ ...input, title: '검수 요청 검증', reviewRequired: true, reviewWorkingDays: 2 })).data.taskId;
  const submitReview = { taskId: reviewTaskId, action: 'submitForReview' };
  await rejected(assignee.respond(submitReview), 'failed-precondition');
  await rejected(owner.respond(submitReview), 'permission-denied');
  await rejected(member.respond(submitReview), 'permission-denied');
  await rejected(assignee.respond({ ...submitReview, reviewCycle: 99 }), 'invalid-argument');
  await assignee.respond({ taskId: reviewTaskId, action: 'accept' });
  await rejected(assignee.respond(submitReview), 'failed-precondition');
  await assignee.respond({ taskId: reviewTaskId, action: 'startProgress' });
  await rejected(assignee.respond({ taskId: reviewTaskId, action: 'complete' }), 'failed-precondition');
  await assignee.respond({ taskId: reviewTaskId, action: 'proposeDueDate', proposedDueDate: progressDue });
  await rejected(assignee.respond(submitReview), 'failed-precondition');
  await rejected(assignee.respond({ taskId: reviewTaskId, action: 'complete' }), 'failed-precondition');
  await owner.respond({ taskId: reviewTaskId, action: 'rejectDueDate' });
  const submissions = await Promise.allSettled([assignee.respond(submitReview), assignee.respond(submitReview)]);
  assert.equal(submissions.filter((result) => result.status === 'fulfilled').length, 1);
  assert.equal(submissions.filter((result) => result.status === 'rejected' && result.reason.code === 'functions/failed-precondition').length, 1);
  const reviewTask = await adminDb.doc(`tasks/${reviewTaskId}`).get();
  assert.equal(reviewTask.get('status'), 'REVIEW_PENDING');
  assert.equal(reviewTask.get('reviewCycle'), 1);
  assert.ok(reviewTask.get('reviewSubmittedAt') instanceof Timestamp);
  assert.equal(reviewTask.get('reviewDeadlineAt').toDate().toISOString(), calculateReviewDeadline(reviewTask.get('reviewSubmittedAt').toDate(), 2).toISOString());
  assert.equal(reviewTask.get('reviewWorkingDays'), 2);
  assert.equal(reviewTask.get('proposedDueDate'), null);
  assert.equal((await getDoc(doc(owner.db, 'tasks', reviewTaskId))).data().status, 'REVIEW_PENDING');
  await rejected(assignee.respond(submitReview), 'failed-precondition');
  await rejected(assignee.respond({ taskId: reviewTaskId, action: 'proposeDueDate', proposedDueDate: progressDue }), 'failed-precondition');
  const reviewEvents = await getDocs(query(collection(owner.db, 'taskEvents'), where('taskId', '==', reviewTaskId)));
  const submitEvent = reviewEvents.docs.find((event) => event.get('action') === 'submitForReview');
  assert.ok(submitEvent);
  assert.equal(submitEvent.get('metadata.reviewCycle'), 1);
  assert.equal(submitEvent.get('metadata.reviewWorkingDays'), 2);
  assert.equal(submitEvent.get('metadata.reviewDeadlineAt'), reviewTask.get('reviewDeadlineAt').toDate().toISOString());
  assert.equal((await adminDb.collection('taskEvents').get()).size, 21);

  await rejected(assignee.respond({ taskId: reviewTaskId, action: 'approveReview' }), 'permission-denied');
  await rejected(outsider.respond({ taskId: reviewTaskId, action: 'rejectReview', rejectionReason: '수정 요청' }), 'permission-denied');
  await rejected(owner.respond({ taskId: reviewTaskId, action: 'rejectReview' }), 'invalid-argument');
  await rejected(owner.respond({ taskId: reviewTaskId, action: 'rejectReview', rejectionReason: ' ' }), 'invalid-argument');
  await rejected(owner.respond({ taskId: reviewTaskId, action: 'rejectReview', rejectionReason: '가'.repeat(1001) }), 'invalid-argument');
  await rejected(assignee.respond({ taskId: reviewTaskId, action: 'resubmitForReview' }), 'failed-precondition');
  await owner.respond({ taskId: reviewTaskId, action: 'rejectReview', rejectionReason: '  수정할 내용이 있습니다.  ' });
  const reworkTask = await adminDb.doc(`tasks/${reviewTaskId}`).get();
  assert.equal(reworkTask.get('status'), 'REWORK');
  assert.equal(reworkTask.get('reviewCycle'), 1);
  assert.equal(reworkTask.get('reviewRejectionReason'), '수정할 내용이 있습니다.');
  assert.equal(reworkTask.get('reviewDeadlineAt'), null);
  assert.equal(reworkTask.get('completionReason'), null);
  await rejected(owner.respond({ taskId: reviewTaskId, action: 'resubmitForReview' }), 'permission-denied');
  await rejected(owner.respond({ taskId: reviewTaskId, action: 'approveReview' }), 'failed-precondition');
  await assignee.respond({ taskId: reviewTaskId, action: 'resubmitForReview' });
  const resubmittedTask = await adminDb.doc(`tasks/${reviewTaskId}`).get();
  assert.equal(resubmittedTask.get('status'), 'REVIEW_PENDING');
  assert.equal(resubmittedTask.get('reviewCycle'), 2);
  assert.equal(resubmittedTask.get('reviewRejectionReason'), null);
  assert.ok(resubmittedTask.get('reviewSubmittedAt') instanceof Timestamp);
  assert.equal(resubmittedTask.get('reviewDeadlineAt').toDate().toISOString(), calculateReviewDeadline(resubmittedTask.get('reviewSubmittedAt').toDate(), 2).toISOString());
  assert.ok(resubmittedTask.get('reviewDeadlineAt').toMillis() > reviewTask.get('reviewDeadlineAt').toMillis());
  const approvals = await Promise.allSettled([
    owner.respond({ taskId: reviewTaskId, action: 'approveReview' }),
    owner.respond({ taskId: reviewTaskId, action: 'approveReview' }),
  ]);
  assert.equal(approvals.filter((result) => result.status === 'fulfilled').length, 1);
  assert.equal(approvals.filter((result) => result.status === 'rejected' && result.reason.code === 'functions/failed-precondition').length, 1);
  const approvedTask = await adminDb.doc(`tasks/${reviewTaskId}`).get();
  assert.equal(approvedTask.get('status'), 'DONE');
  assert.equal(approvedTask.get('completionReason'), 'APPROVED');
  assert.equal(approvedTask.get('reviewCycle'), 2);
  assert.equal(approvedTask.get('reviewDeadlineAt'), null);
  await rejected(owner.respond({ taskId: reviewTaskId, action: 'rejectReview', rejectionReason: '다시 반려' }), 'failed-precondition');

  await rejected(owner.respond({ taskId: channelTaskId, action: 'complete' }), 'permission-denied');
  await rejected(assignee.respond({ taskId: channelTaskId, action: 'approveReview' }), 'permission-denied');
  await assignee.respond({ taskId: channelTaskId, action: 'complete' });
  const completedTask = await adminDb.doc(`tasks/${channelTaskId}`).get();
  assert.equal(completedTask.get('status'), 'DONE');
  assert.equal(completedTask.get('completionReason'), 'NO_REVIEW');
  await rejected(assignee.respond({ taskId: channelTaskId, action: 'complete' }), 'failed-precondition');
  const reviewHistory = await getDocs(query(collection(owner.db, 'taskEvents'), where('taskId', '==', reviewTaskId)));
  assert.equal(reviewHistory.docs.filter((event) => event.get('action') === 'rejectReview').length, 1);
  assert.equal(reviewHistory.docs.find((event) => event.get('action') === 'rejectReview')?.get('metadata.rejectionReason'), '수정할 내용이 있습니다.');
  assert.equal(reviewHistory.docs.find((event) => event.get('action') === 'resubmitForReview')?.get('metadata.reviewCycle'), 2);
  assert.equal(reviewHistory.docs.find((event) => event.get('action') === 'resubmitForReview')?.get('metadata.reviewDeadlineAt'), resubmittedTask.get('reviewDeadlineAt').toDate().toISOString());
  assert.equal((await adminDb.collection('taskEvents').get()).size, 25);

  const selfTaskId = (await member.create({
    ...input, sourceMessageId: 'task-dm-source', title: '본인 담당 업무', assigneeId: member.user.uid,
  })).data.taskId;
  const selfTask = await adminDb.doc(`tasks/${selfTaskId}`).get();
  assert.equal(selfTask.get('requesterId'), member.user.uid);
  assert.equal(selfTask.get('assigneeId'), member.user.uid);
  assert.equal(selfTask.get('status'), 'ACCEPTED');
  assert.equal(selfTask.get('createdAt').toMillis(), selfTask.get('updatedAt').toMillis());
  const selfEvents = await getDocs(query(collection(member.db, 'taskEvents'), where('taskId', '==', selfTaskId)));
  assert.equal(selfEvents.size, 1);
  assert.equal(selfEvents.docs[0].get('action'), 'accept');
  assert.equal(selfEvents.docs[0].get('actorId'), member.user.uid);
  assert.equal(selfEvents.docs[0].get('metadata.automatic'), true);
  await rejected(member.respond({ taskId: selfTaskId, action: 'accept' }), 'failed-precondition');
  await member.respond({ taskId: selfTaskId, action: 'startProgress' });
  assert.equal((await adminDb.doc(`tasks/${selfTaskId}`).get()).get('status'), 'IN_PROGRESS');

  const delegatedId = (await owner.create({ ...input, title: '다른 요청자 업무', requesterId: member.user.uid })).data.taskId;
  const delegated = await adminDb.doc(`tasks/${delegatedId}`).get();
  assert.equal(delegated.get('createdById'), owner.user.uid);
  assert.equal(delegated.get('requesterId'), member.user.uid);
  assert.equal(delegated.get('status'), 'REQUESTED');

  const privateDelegatedId = (await member.create({
    ...input, sourceMessageId: 'task-dm-source', title: 'DM 요청자 지정', requesterId: owner.user.uid,
  })).data.taskId;
  const privateDelegated = await adminDb.doc(`tasks/${privateDelegatedId}`).get();
  assert.equal(privateDelegated.get('sourceType'), 'dm');
  assert.equal(privateDelegated.get('createdById'), member.user.uid);
  assert.equal(privateDelegated.get('requesterId'), owner.user.uid);
  assert.equal('dmRoomId' in privateDelegated.data(), false);
  await assert.rejects(getDoc(doc(owner.db, 'messages', 'task-dm-source')), (error) => error.code === 'permission-denied');

  const selfDelegatedId = (await owner.create({
    ...input, title: '요청자를 지정한 본인 담당 업무', requesterId: member.user.uid, assigneeId: owner.user.uid,
  })).data.taskId;
  const selfDelegated = await adminDb.doc(`tasks/${selfDelegatedId}`).get();
  assert.equal(selfDelegated.get('requesterId'), member.user.uid);
  assert.equal(selfDelegated.get('createdById'), owner.user.uid);
  assert.equal(selfDelegated.get('status'), 'ACCEPTED');
  const selfDelegatedEvents = await getDocs(query(collection(owner.db, 'taskEvents'), where('taskId', '==', selfDelegatedId)));
  assert.equal(selfDelegatedEvents.size, 1);
  assert.equal(selfDelegatedEvents.docs[0].get('actorId'), owner.user.uid);
  assert.equal(selfDelegatedEvents.docs[0].get('metadata.automatic'), true);

  console.log('PASS: requester selection, creator attribution, self-assignment, permissions, progress, review, completion, and history.');
} finally {
  for (const app of apps) await deleteApp(app);
  await deleteAdminApp(admin);
}
