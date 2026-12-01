import { collection, documentId, getDocsFromServer, limit, orderBy, query, startAfter, where, type DocumentData, type Firestore, type QueryDocumentSnapshot } from 'firebase/firestore';
import type { CreatedMessage, RoomTarget } from '@talkgo/contracts';

export const MESSAGE_PAGE_SIZE = 30;
export type MessageCursor = QueryDocumentSnapshot<DocumentData>;

export interface MessagePage {
  messages: CreatedMessage[];
  cursor: MessageCursor | undefined;
  hasMore: boolean;
}

export async function collectMessagePages(
  fetchPage: (after?: MessageCursor) => Promise<MessagePage>,
  anchorMessageId: string | null | undefined,
  focusedMessageId?: string | null,
) {
  const messages: CreatedMessage[] = [];
  const stopAt = focusedMessageId ?? anchorMessageId;
  const scanOlder = anchorMessageId !== undefined || Boolean(focusedMessageId);
  let after: MessageCursor | undefined;
  let page: MessagePage;
  let newestMessageId: string | null = null;
  do {
    page = await fetchPage(after);
    if (newestMessageId === null) newestMessageId = page.messages[0]?.messageId ?? null;
    messages.push(...page.messages);
    after = page.cursor;
    if (!scanOlder || (stopAt && page.messages.some((item) => item.messageId === stopAt))) break;
  } while (page.hasMore && after);
  return { messages, cursor: after, hasMore: page.hasMore, newestMessageId };
}

export async function fetchMessagePage(db: Firestore, target: RoomTarget, after?: MessageCursor): Promise<MessagePage> {
  const roomField = target.kind === 'channel' ? 'channelId' : 'dmRoomId';
  const conditions = [
    where('workspaceId', '==', target.workspaceId),
    where('sourceType', '==', target.kind),
    where(roomField, '==', target.roomId),
    orderBy('createdAt', 'desc'),
    orderBy(documentId(), 'desc'),
    ...(after ? [startAfter(after)] : []),
    limit(MESSAGE_PAGE_SIZE),
  ];
  const snapshot = await getDocsFromServer(query(collection(db, 'messages'), ...conditions));
  const messages = snapshot.docs.map((item): CreatedMessage => {
    const data = item.data();
    return {
      workspaceId: target.workspaceId,
      kind: target.kind,
      roomId: target.roomId,
      messageId: item.id,
      clientMessageId: data.clientMessageId,
      senderId: data.senderId,
      content: data.content,
      createdAt: data.createdAt.toDate().toISOString(),
    };
  });
  return {
    messages,
    cursor: snapshot.docs.at(-1),
    hasMore: snapshot.size === MESSAGE_PAGE_SIZE,
  };
}
