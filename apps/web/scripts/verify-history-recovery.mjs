import assert from 'node:assert/strict';
import { createServer } from 'vite';

const server = await createServer({ root: process.cwd(), server: { middlewareMode: true } });

try {
  const { collectMessagePages } = await server.ssrLoadModule('/src/features/chat/messageHistory.ts');
  const { useLiveChatStore } = await server.ssrLoadModule('/src/features/chat/useLiveChatStore.ts');
  const key = 'member:team:channel:general';
  const all = Array.from({ length: 65 }, (_, index) => ({
    workspaceId: 'team', kind: 'channel', roomId: 'general',
    messageId: `message-${index}`, clientMessageId: `client-${index}`,
    senderId: 'sender', content: `Content ${index}`,
    createdAt: new Date(Date.UTC(2026, 10, 30, 0, 0, index)).toISOString(),
  }));
  const newestFirst = [...all].reverse();
  const fetchPage = async (after = 0) => {
    const messages = newestFirst.slice(after, after + 30);
    return { messages, cursor: messages.length ? after + messages.length : undefined, hasMore: messages.length === 30 };
  };

  const initial = await collectMessagePages(fetchPage, undefined);
  assert.equal(initial.messages.length, 30, 'First load should read one page.');
  assert.equal(initial.hasMore, true);
  const emptyRoomCatchup = await collectMessagePages(fetchPage, null);
  assert.equal(emptyRoomCatchup.messages.length, 65, 'Previously empty rooms must recover every missed page.');
  const focused = await collectMessagePages(fetchPage, undefined, 'message-2');
  assert.equal(focused.messages.length, 65, 'An older focused message must be found beyond the first page.');

  const store = useLiveChatStore.getState();
  store.resetChat();
  store.reconcileHistory(key, all.slice(0, 6), 'message-5');
  store.receive(key, all[64]); // A new Socket event can arrive before history recovery starts.
  let calls = 0;
  await assert.rejects(collectMessagePages(async (after) => {
    calls += 1;
    if (calls === 2) throw new Error('Second page unavailable');
    return fetchPage(after);
  }, useLiveChatStore.getState().historyAnchorsByRoom[key]), /Second page unavailable/);
  assert.equal(useLiveChatStore.getState().historyAnchorsByRoom[key], 'message-5');
  assert.equal(useLiveChatStore.getState().messagesByRoom[key].length, 7, 'A failed multi-page refresh must not partially merge.');

  const recovered = await collectMessagePages(fetchPage, useLiveChatStore.getState().historyAnchorsByRoom[key]);
  assert.equal(recovered.messages.length, 60);
  useLiveChatStore.getState().reconcileHistory(key, recovered.messages, recovered.newestMessageId);
  const messages = useLiveChatStore.getState().messagesByRoom[key];
  assert.equal(messages.length, 65);
  assert.equal(new Set(messages.map((message) => message.messageId)).size, 65, 'Socket and history copies must merge once.');
  assert.equal(useLiveChatStore.getState().historyAnchorsByRoom[key], 'message-64');
  const sentAfterReconnect = { ...all[64], messageId: 'message-65', clientMessageId: 'client-65', content: 'Sent after reconnect' };
  useLiveChatStore.getState().addPending(key, { clientMessageId: 'client-65', senderId: 'sender', content: sentAfterReconnect.content, createdAt: Date.now(), status: 'sending' });
  useLiveChatStore.getState().receive(key, sentAfterReconnect);
  useLiveChatStore.getState().mergeHistory(key, [sentAfterReconnect]);
  assert.equal(useLiveChatStore.getState().messagesByRoom[key].filter((message) => message.clientMessageId === 'client-65').length, 1);
  assert.equal(useLiveChatStore.getState().messagesByRoom[key].find((message) => message.clientMessageId === 'client-65').status, 'sent');
  store.resetChat();
  assert.deepEqual(useLiveChatStore.getState().historyAnchorsByRoom, {});
  console.log('History pagination, failed-page retry, Socket race, focus, and deduplication passed.');
} finally {
  await server.close();
}
