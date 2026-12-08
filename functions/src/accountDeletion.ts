import { type DocumentReference, type Firestore, type Query } from 'firebase-admin/firestore';
import { getAuth } from 'firebase-admin/auth';
import { getStorage } from 'firebase-admin/storage';
import { HttpsError } from 'firebase-functions/v2/https';

async function deleteInBatches(db: Firestore, refs: DocumentReference[]) {
  for (let offset = 0; offset < refs.length; offset += 450) {
    const batch = db.batch();
    refs.slice(offset, offset + 450).forEach((ref) => batch.delete(ref));
    await batch.commit();
  }
}

async function deleteQuery(db: Firestore, query: Query) {
  let cursor;
  while (true) {
    const page = await (cursor ? query.startAfter(cursor) : query).limit(400).get();
    if (page.empty) return;
    const batch = db.batch();
    page.docs.forEach((document) => batch.delete(document.ref));
    await batch.commit();
    if (page.size < 400) return;
    cursor = page.docs[page.docs.length - 1];
  }
}

export async function deleteAccountData(db: Firestore, uid: string, email: string) {
  const memberships = await db.collection(`users/${uid}/workspaces`).get();
  const workspaceIds = memberships.docs.map((item) => item.id);
  const ownership = await Promise.all(workspaceIds.map((workspaceId) => db.doc(`workspaces/${workspaceId}`).get()));
  if (ownership.some((workspace) => workspace.exists && workspace.get('ownerId') === uid)) {
    throw new HttpsError('failed-precondition', '계정 삭제 전에 소유한 워크스페이스를 다른 멤버에게 이전하거나 삭제해 주세요.');
  }

  const refs = [db.doc(`users/${uid}`), db.doc(`meetupPrivatePreferences/${uid}`), db.doc(`notificationPreferences/${uid}`), db.doc(`chatRateLimits/${uid}`)];
  for (const workspaceId of workspaceIds) refs.push(db.doc(`users/${uid}/workspaces/${workspaceId}`), db.doc(`workspaces/${workspaceId}/members/${uid}`));
  await Promise.all([
    deleteQuery(db, db.collection('notifications').where('recipientId', '==', uid)),
    deleteQuery(db, db.collection(`pushSubscriptions/${uid}/tokens`)),
    deleteQuery(db, db.collection('workspaceInvites').where('invitedEmail', '==', email.toLowerCase())),
    deleteQuery(db, db.collection(`userBlocks/${uid}/blocked`)),
    deleteQuery(db, db.collectionGroup('blocked').where('blockedId', '==', uid)),
    deleteQuery(db, db.collection('workspaceDocuments').where('uploaderId', '==', uid)),
  ]);
  await deleteInBatches(db, refs);
  for (const workspaceId of workspaceIds) {
    const prefix = `workspaces/${workspaceId}/uploads/${uid}/`;
    const [files] = await getStorage().bucket().getFiles({ prefix });
    await Promise.all(files.map((file) => file.delete({ ignoreNotFound: true })));
  }
  await Promise.all([
    deleteQuery(db, db.collection('usageCounters').where('userId', '==', uid)),
    deleteQuery(db, db.collection('aiUsage').where('userId', '==', uid)),
  ]);
  await deleteInBatches(db, refs);
  await getAuth().deleteUser(uid);
  return { deleted: true };
}
