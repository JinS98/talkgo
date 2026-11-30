import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import { initializeApp as initializeAdminApp, deleteApp as deleteAdminApp } from 'firebase-admin/app';
import { getFirestore as getAdminFirestore } from 'firebase-admin/firestore';
import { initializeApp, deleteApp } from 'firebase/app';
import { connectAuthEmulator, createUserWithEmailAndPassword, getAuth, getIdToken } from 'firebase/auth';
import { collection, connectFirestoreEmulator, doc, getDoc, getDocsFromServer, getFirestore, limit, onSnapshot, orderBy, query, setDoc, where } from 'firebase/firestore';
import { io } from 'socket.io-client';
import { createSocketApp, listenSocketApp, closeSocketApp } from '../dist/app.js';
import { createFirebaseSocketServices } from '../dist/firebase.js';

const projectId = 'demo-taskgo';
assert.equal(process.env.GCLOUD_PROJECT, projectId, 'Run with the demo-taskgo emulators.');
assert.ok(process.env.FIREBASE_AUTH_EMULATOR_HOST && process.env.FIRESTORE_EMULATOR_HOST);
const authPort = Number(process.env.FIREBASE_AUTH_EMULATOR_HOST.split(':').at(-1));
const firestorePort = Number(process.env.FIRESTORE_EMULATOR_HOST.split(':').at(-1));
const workspaceId = 'transport-benchmark';
const roomId = 'transport-general';
const target = { workspaceId, kind: 'channel', roomId };
const origin = 'http://localhost:5173';
const messagesToSend = 12;
const admin = initializeAdminApp({ projectId }, 'transport-benchmark-fixture');
const db = getAdminFirestore(admin);
const services = createFirebaseSocketServices(projectId);
const serviceCalls = { authorizeRoom: 0, saveMessage: 0 };
const app = createSocketApp({ allowedOrigins: [origin], services: {
  ...services,
  async canAccessRoom(uid, room) { serviceCalls.authorizeRoom += 1; return services.canAccessRoom(uid, room); },
  async saveMessage(uid, message) { serviceCalls.saveMessage += 1; return services.saveMessage(uid, message); },
} });
const clientApps = [];
const sockets = [];
const unsubscribes = [];
let listening = false;

function eventCollector() {
  const seen = new Map();
  const waiters = new Map();
  let total = 0;
  return {
    record(id) {
      total += 1;
      if (!seen.has(id)) seen.set(id, performance.now());
      const waiter = waiters.get(id);
      if (waiter) { waiter(seen.get(id)); waiters.delete(id); }
    },
    wait(id) {
      if (seen.has(id)) return Promise.resolve(seen.get(id));
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { waiters.delete(id); reject(new Error(`Message ${id} did not arrive.`)); }, 15000);
        waiters.set(id, (time) => { clearTimeout(timer); resolve(time); });
      });
    },
    count: () => total,
  };
}

async function account(name) {
  const clientApp = initializeApp({ apiKey: 'demo-taskgo-key', authDomain: 'demo-taskgo.firebaseapp.com', projectId, appId: 'demo-taskgo-web' }, name);
  clientApps.push(clientApp);
  const auth = getAuth(clientApp);
  connectAuthEmulator(auth, `http://127.0.0.1:${authPort}`, { disableWarnings: true });
  const firestore = getFirestore(clientApp);
  connectFirestoreEmulator(firestore, '127.0.0.1', firestorePort);
  const email = `${name}@example.com`;
  const { user } = await createUserWithEmailAndPassword(auth, email, 'StrongPass123!');
  return { uid: user.uid, token: await getIdToken(user, true), db: firestore };
}

async function connect(url, token) {
  const socket = io(url, { autoConnect: false, reconnection: false, transports: ['websocket'], extraHeaders: { Origin: origin }, auth: { token } });
  sockets.push(socket);
  const connected = new Promise((resolve, reject) => { socket.once('connect', resolve); socket.once('connect_error', reject); });
  socket.connect();
  await connected;
  return socket;
}

async function ack(socket, event, payload) {
  const result = await socket.timeout(15000).emitWithAck(event, payload);
  assert.equal(result.ok, true, `${event}: ${JSON.stringify(result)}`);
  return result.data;
}

function messageQuery(clientDb) {
  return query(collection(clientDb, 'messages'), where('workspaceId', '==', workspaceId), where('sourceType', '==', 'channel'), where('channelId', '==', roomId), orderBy('createdAt', 'desc'), limit(30));
}

function observe(clientDb, collector) {
  let resolveReady;
  let rejectReady;
  const ready = new Promise((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
  const unsubscribe = onSnapshot(messageQuery(clientDb), { includeMetadataChanges: true }, (snapshot) => {
    for (const change of snapshot.docChanges()) if (change.type === 'added') collector.record(change.doc.get('clientMessageId'));
    if (!snapshot.metadata.fromCache) resolveReady(snapshot.size);
  }, rejectReady);
  unsubscribes.push(unsubscribe);
  return { ready, unsubscribe };
}

function summary(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const quantile = (p) => sorted[Math.ceil(sorted.length * p) - 1];
  return { p50: Number(quantile(0.5).toFixed(1)), p95: Number(quantile(0.95).toFixed(1)), max: Number(sorted.at(-1).toFixed(1)) };
}

try {
  const [owner, member, outsider] = await Promise.all([account('transport-owner'), account('transport-member'), account('transport-outsider')]);
  const batch = db.batch();
  batch.set(db.doc(`workspaces/${workspaceId}`), { name: 'Transport Benchmark', ownerId: owner.uid, type: 'work' });
  batch.set(db.doc(`workspaces/${workspaceId}/members/${owner.uid}`), { uid: owner.uid, role: 'owner' });
  batch.set(db.doc(`workspaces/${workspaceId}/members/${member.uid}`), { uid: member.uid, role: 'member' });
  batch.set(db.doc(`channels/${roomId}`), { workspaceId, name: 'General' });
  await batch.commit();

  const address = await listenSocketApp(app, 0, '127.0.0.1');
  listening = true;
  const url = `http://127.0.0.1:${address.port}`;
  const [ownerSocket, memberSocket, outsiderSocket] = await Promise.all([connect(url, owner.token), connect(url, member.token), connect(url, outsider.token)]);
  await ack(ownerSocket, 'room:join', target);
  await ack(memberSocket, 'room:join', target);
  const deniedJoin = await outsiderSocket.timeout(15000).emitWithAck('room:join', target);
  assert.equal(deniedJoin.ok, false);
  assert.equal(deniedJoin.error.code, 'FORBIDDEN');

  const ownerSocketEvents = eventCollector();
  const memberSocketEvents = eventCollector();
  const ownerFirestoreEvents = eventCollector();
  const memberFirestoreEvents = eventCollector();
  ownerSocket.on('message:created', (message) => ownerSocketEvents.record(message.clientMessageId));
  memberSocket.on('message:created', (message) => memberSocketEvents.record(message.clientMessageId));
  const ownerListener = observe(owner.db, ownerFirestoreEvents);
  let memberListener = observe(member.db, memberFirestoreEvents);
  assert.equal(await ownerListener.ready, 0);
  assert.equal(await memberListener.ready, 0);
  await assert.rejects(getDocsFromServer(messageQuery(outsider.db)), (error) => error.code === 'permission-denied');
  await assert.rejects(setDoc(doc(owner.db, 'messages', 'forged-write'), { workspaceId, content: 'forged' }), (error) => error.code === 'permission-denied');

  serviceCalls.authorizeRoom = 0;
  serviceCalls.saveMessage = 0;
  const ackMs = [];
  const socketMs = [];
  const firestoreMs = [];
  const ids = [];
  for (let index = 0; index < messagesToSend; index += 1) {
    const clientMessageId = `transport-${index}`;
    const start = performance.now();
    const response = await ack(ownerSocket, 'message:send', { ...target, clientMessageId, content: `Comparison message ${index}` });
    ackMs.push(performance.now() - start);
    ids.push(response.messageId);
    const [socketAt, firestoreAt] = await Promise.all([memberSocketEvents.wait(clientMessageId), memberFirestoreEvents.wait(clientMessageId)]);
    socketMs.push(socketAt - start);
    firestoreMs.push(firestoreAt - start);
    await ownerSocketEvents.wait(clientMessageId);
    await ownerFirestoreEvents.wait(clientMessageId);
  }

  assert.equal(new Set(ids).size, messagesToSend);
  assert.equal((await db.collection('messages').get()).size, messagesToSend, 'Each send must persist once.');
  assert.equal(ownerSocketEvents.count(), messagesToSend);
  assert.equal(memberSocketEvents.count(), messagesToSend);
  assert.equal(ownerFirestoreEvents.count(), messagesToSend);
  assert.equal(memberFirestoreEvents.count(), messagesToSend);
  assert.equal(serviceCalls.saveMessage, messagesToSend);
  assert.equal(serviceCalls.authorizeRoom, messagesToSend * 3, 'Sender plus two recipients should be checked per message.');
  const measuredCalls = { ...serviceCalls };

  const duplicateAck = await ack(ownerSocket, 'message:send', { ...target, clientMessageId: 'transport-0', content: 'Comparison message 0' });
  assert.equal(duplicateAck.messageId, ids[0]);
  await delay(150);
  assert.equal((await db.collection('messages').get()).size, messagesToSend);
  assert.equal(memberSocketEvents.count(), messagesToSend, 'Retry must not broadcast again.');
  assert.equal(memberFirestoreEvents.count(), messagesToSend, 'Retry must not write again.');
  await assert.rejects(getDoc(doc(outsider.db, 'messages', ids[0])), (error) => error.code === 'permission-denied');

  memberListener.unsubscribe();
  const reconnectCollector = eventCollector();
  const reconnectStarted = performance.now();
  memberListener = observe(member.db, reconnectCollector);
  assert.equal(await memberListener.ready, messagesToSend);
  const reconnectMs = performance.now() - reconnectStarted;
  assert.equal(reconnectCollector.count(), messagesToSend, 'A fresh listener replays the current window.');

  console.log(JSON.stringify({ environment: 'local Firebase emulators; Node clients; no production latency or billing', messages: messagesToSend, recipients: 2, latencyMs: { socketAck: summary(ackMs), socketRecipient: summary(socketMs), firestoreListenerRecipient: summary(firestoreMs), firestoreListenerReconnect: Number(reconnectMs.toFixed(1)) }, observed: { socketAuthorizationCalls: measuredCalls.authorizeRoom, socketSaveCalls: measuredCalls.saveMessage, listenerAddedDocuments: ownerFirestoreEvents.count() + memberFirestoreEvents.count(), listenerReconnectDocuments: reconnectCollector.count(), persistedMessages: messagesToSend }, access: 'outsider Socket join/list/get and client writes denied; duplicate retry had no second write or broadcast' }));
} finally {
  for (const unsubscribe of unsubscribes) unsubscribe();
  for (const socket of sockets) socket.disconnect();
  if (listening) await closeSocketApp(app);
  await services.close();
  for (const clientApp of clientApps) await deleteApp(clientApp);
  await deleteAdminApp(admin);
}
