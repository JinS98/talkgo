import assert from 'node:assert/strict';
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing';

const projectId = 'demo-taskgo';
const [firestoreHost, firestorePort] = process.env.FIRESTORE_EMULATOR_HOST.split(':');
const [storageHost, storagePort] = process.env.FIREBASE_STORAGE_EMULATOR_HOST.split(':');
const rules = await initializeTestEnvironment({
  projectId,
  firestore: { host: firestoreHost, port: Number(firestorePort) },
  storage: { host: storageHost, port: Number(storagePort) },
});
const workspaceId = 'storage-rules-workspace';
const imagePath = `workspaces/${workspaceId}/uploads/alice/pending-photo`;
const readyPath = `workspaces/${workspaceId}/uploads/alice/ready-photo`;
const pendingImage = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
const record = (documentId, status, uploaderId, contentType, size, workspace = workspaceId) => ({ documentId, workspaceId: workspace, uploaderId, name: `${documentId}.png`, contentType, size, status, createdAt: new Date() });

try {
  await rules.withSecurityRulesDisabled(async (context) => {
    await context.firestore().doc(`workspaces/${workspaceId}`).set({ name: 'Storage rules test', ownerId: 'alice' });
    await context.firestore().doc(`workspaces/${workspaceId}/members/alice`).set({ uid: 'alice', role: 'owner' });
    await context.firestore().doc(`workspaces/${workspaceId}/members/bob`).set({ uid: 'bob', role: 'member' });
    await context.firestore().doc('workspaceDocuments/ready-photo').set(record('ready-photo', 'READY', 'alice', 'image/png', 1));
    await context.firestore().doc('workspaceDocuments/pending-photo').set(record('pending-photo', 'PENDING', 'alice', 'image/png', pendingImage.length));
    await context.storage().ref(readyPath).put(new Uint8Array([1]), { contentType: 'image/png', customMetadata: { scanStatus: 'ready' } });
  });

  const aliceRules = rules.authenticatedContext('alice').storage().ref();
  const bobRules = rules.authenticatedContext('bob').storage().ref();
  const outsiderRules = rules.authenticatedContext('outsider').storage().ref();
  await assertSucceeds(aliceRules.child(imagePath).put(pendingImage, { contentType: 'image/png' }));
  await assertFails(aliceRules.child(imagePath).getMetadata());
  await assertFails(bobRules.child(`workspaces/${workspaceId}/uploads/alice/forged.png`).put(new Uint8Array([1]), { contentType: 'image/png' }));
  await assertFails(outsiderRules.child(`workspaces/${workspaceId}/uploads/outsider/other.png`).put(new Uint8Array([1]), { contentType: 'image/png' }));
  await assertFails(aliceRules.child(`workspaces/${workspaceId}/uploads/alice/spoof.png`).put(new Uint8Array([1]), { contentType: 'image/png', customMetadata: { scanStatus: 'ready' } }));
  await assertFails(aliceRules.child(`workspaces/${workspaceId}/uploads/alice/ready-photo`).put(new Uint8Array([1]), { contentType: 'image/png' }));
  await assertSucceeds(aliceRules.child(readyPath).getMetadata());
  await assertSucceeds(bobRules.child(readyPath).getMetadata());
  await assertFails(outsiderRules.child(readyPath).getMetadata());
  await assertFails(aliceRules.child(readyPath).delete());
  await assertFails(aliceRules.child(imagePath).delete());
  console.log('Storage member path, pending document records, quarantine metadata, cross-user read, and server-only deletion rules passed.');
} finally {
  await rules.cleanup();
}
