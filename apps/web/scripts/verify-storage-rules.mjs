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
const imagePath = `workspaces/${workspaceId}/uploads/alice/photo.png`;

try {
  await rules.withSecurityRulesDisabled(async (context) => {
    await context.firestore().doc(`workspaces/${workspaceId}`).set({ name: 'Storage rules test', ownerId: 'alice' });
    await context.firestore().doc(`workspaces/${workspaceId}/members/alice`).set({ uid: 'alice', role: 'owner' });
    await context.firestore().doc(`workspaces/${workspaceId}/members/bob`).set({ uid: 'bob', role: 'member' });
    await context.storage().ref(`workspaces/${workspaceId}/uploads/alice/ready.png`).put(new Uint8Array([1]), { contentType: 'image/png', customMetadata: { scanStatus: 'ready' } });
  });

  const aliceRules = rules.authenticatedContext('alice').storage().ref();
  const bobRules = rules.authenticatedContext('bob').storage().ref();
  const outsiderRules = rules.authenticatedContext('outsider').storage().ref();
  await assertSucceeds(aliceRules.child(imagePath).put(new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), { contentType: 'image/png' }));
  await assertFails(aliceRules.child(imagePath).getMetadata());
  await assertFails(bobRules.child(`workspaces/${workspaceId}/uploads/alice/forged.png`).put(new Uint8Array([1]), { contentType: 'image/png' }));
  await assertFails(outsiderRules.child(`workspaces/${workspaceId}/uploads/outsider/other.png`).put(new Uint8Array([1]), { contentType: 'image/png' }));
  await assertFails(aliceRules.child(`workspaces/${workspaceId}/uploads/alice/spoof.png`).put(new Uint8Array([1]), { contentType: 'image/png', customMetadata: { scanStatus: 'ready' } }));
  await assertSucceeds(aliceRules.child(`workspaces/${workspaceId}/uploads/alice/ready.png`).getMetadata());
  await assertSucceeds(bobRules.child(`workspaces/${workspaceId}/uploads/alice/ready.png`).getMetadata());
  await assertFails(outsiderRules.child(`workspaces/${workspaceId}/uploads/alice/ready.png`).getMetadata());
  console.log('Storage member path, uploader ownership, quarantine metadata, and cross-user read rules passed.');
} finally {
  await rules.cleanup();
}
