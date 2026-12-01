import { create } from 'zustand';
import type { CreatedMessage, RoomTarget } from '@talkgo/contracts';

export type LiveMessageStatus = 'sending' | 'sent' | 'failed';

export interface LiveChatMessage {
  clientMessageId: string;
  messageId?: string;
  senderId: string;
  content: string;
  createdAt: number;
  status: LiveMessageStatus;
}

interface LiveChatState {
  messagesByRoom: Record<string, LiveChatMessage[]>;
  historyAnchorsByRoom: Record<string, string | null>;
  draftsByRoom: Record<string, string>;
  setDraft: (key: string, value: string) => void;
  addPending: (key: string, message: LiveChatMessage) => void;
  confirm: (key: string, clientMessageId: string, messageId: string) => void;
  fail: (key: string, clientMessageId: string) => void;
  retry: (key: string, clientMessageId: string) => void;
  receive: (key: string, message: CreatedMessage) => void;
  mergeHistory: (key: string, messages: CreatedMessage[]) => void;
  reconcileHistory: (key: string, messages: CreatedMessage[], newestMessageId: string | null) => void;
  resetChat: () => void;
}

export function liveRoomKey(viewerId: string, target: RoomTarget): string {
  return `${viewerId}:${target.workspaceId}:${target.kind}:${target.roomId}`;
}

function mergeMessages(current: LiveChatMessage[], incoming: CreatedMessage[]): LiveChatMessage[] {
  const merged = [...current];
  const byMessageId = new Map<string, number>();
  const byClientId = new Map<string, number>();
  for (const [index, item] of merged.entries()) {
    if (item.messageId) byMessageId.set(item.messageId, index);
    byClientId.set(JSON.stringify([item.senderId, item.clientMessageId]), index);
  }
  for (const message of incoming) {
    const next: LiveChatMessage = {
      clientMessageId: message.clientMessageId,
      messageId: message.messageId,
      senderId: message.senderId,
      content: message.content,
      createdAt: Date.parse(message.createdAt),
      status: 'sent',
    };
    const clientKey = JSON.stringify([message.senderId, message.clientMessageId]);
    const index = byMessageId.get(message.messageId) ?? byClientId.get(clientKey);
    if (index === undefined) {
      byMessageId.set(message.messageId, merged.length);
      byClientId.set(clientKey, merged.length);
      merged.push(next);
    } else {
      byMessageId.set(message.messageId, index);
      byClientId.set(clientKey, index);
      merged[index] = next;
    }
  }
  return merged.sort((a, b) => a.createdAt - b.createdAt
    || (a.messageId ?? a.clientMessageId).localeCompare(b.messageId ?? b.clientMessageId));
}

export const useLiveChatStore = create<LiveChatState>()((set) => ({
  messagesByRoom: {},
  historyAnchorsByRoom: {},
  draftsByRoom: {},
  setDraft: (key, value) => set((state) => ({ draftsByRoom: { ...state.draftsByRoom, [key]: value } })),
  addPending: (key, message) => set((state) => ({ messagesByRoom: { ...state.messagesByRoom, [key]: [...(state.messagesByRoom[key] ?? []), message] } })),
  confirm: (key, clientMessageId, messageId) => set((state) => ({
    messagesByRoom: { ...state.messagesByRoom, [key]: (state.messagesByRoom[key] ?? []).map((item) => item.clientMessageId === clientMessageId ? { ...item, messageId, status: 'sent' } : item) },
  })),
  fail: (key, clientMessageId) => set((state) => ({
    messagesByRoom: { ...state.messagesByRoom, [key]: (state.messagesByRoom[key] ?? []).map((item) => item.clientMessageId === clientMessageId && !item.messageId ? { ...item, status: 'failed' } : item) },
  })),
  retry: (key, clientMessageId) => set((state) => ({
    messagesByRoom: { ...state.messagesByRoom, [key]: (state.messagesByRoom[key] ?? []).map((item) => item.clientMessageId === clientMessageId ? { ...item, status: 'sending' } : item) },
  })),
  receive: (key, message) => set((state) => ({
    messagesByRoom: { ...state.messagesByRoom, [key]: mergeMessages(state.messagesByRoom[key] ?? [], [message]) },
  })),
  mergeHistory: (key, messages) => set((state) => ({
    messagesByRoom: { ...state.messagesByRoom, [key]: mergeMessages(state.messagesByRoom[key] ?? [], messages) },
  })),
  reconcileHistory: (key, messages, newestMessageId) => set((state) => ({
    messagesByRoom: { ...state.messagesByRoom, [key]: mergeMessages(state.messagesByRoom[key] ?? [], messages) },
    historyAnchorsByRoom: { ...state.historyAnchorsByRoom, [key]: newestMessageId },
  })),
  resetChat: () => set({ messagesByRoom: {}, historyAnchorsByRoom: {}, draftsByRoom: {} }),
}));
