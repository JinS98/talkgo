export type SocketProtocolVersion = 1;

export type RoomKind = 'channel' | 'dm';
export type SocketErrorCode = 'INVALID_REQUEST' | 'FORBIDDEN' | 'BLOCKED' | 'CONFLICT' | 'RATE_LIMITED' | 'AUTH_EXPIRED' | 'FEATURE_NOT_READY' | 'INTERNAL_ERROR';

export interface RoomTarget {
  workspaceId: string;
  roomId: string;
  kind: RoomKind;
}

export interface SocketError {
  code: SocketErrorCode;
  message: string;
}

export type SocketAck<T> = { ok: true; data: T } | { ok: false; error: SocketError };

export interface SendMessageRequest extends RoomTarget {
  clientMessageId: string;
  content: string;
}

export interface CreatedMessage extends SendMessageRequest {
  messageId: string;
  senderId: string;
  createdAt: string;
}

export interface TypingRequest extends RoomTarget {
  active: boolean;
}

export interface ReadMessageRequest extends RoomTarget {
  messageId: string;
}

export interface PresenceTarget {
  workspaceId: string;
}

export interface RoomReadMarker {
  userId: string;
  messageId: string;
  messageCreatedAt: string;
}

export interface ServerToClientEvents {
  'server:ready': (payload: { protocolVersion: SocketProtocolVersion }) => void;
  'message:created': (message: CreatedMessage) => void;
  'typing:changed': (payload: TypingRequest & { userId: string }) => void;
  'presence:changed': (payload: PresenceTarget & { userId: string; online: boolean }) => void;
  'room:read:changed': (payload: RoomTarget & RoomReadMarker) => void;
}

export interface ClientToServerEvents {
  'room:join': (target: RoomTarget, ack: (result: SocketAck<{ joined: true; readMarkers: RoomReadMarker[] }>) => void) => void;
  'room:leave': (target: RoomTarget, ack: (result: SocketAck<{ left: true }>) => void) => void;
  'message:send': (message: SendMessageRequest, ack: (result: SocketAck<{ messageId: string }>) => void) => void;
  'typing:set': (payload: TypingRequest, ack: (result: SocketAck<{ accepted: true }>) => void) => void;
  'room:read': (payload: ReadMessageRequest, ack: (result: SocketAck<{ accepted: true }>) => void) => void;
  'presence:join': (payload: PresenceTarget, ack: (result: SocketAck<{ onlineUserIds: string[] }>) => void) => void;
  'presence:leave': (payload: PresenceTarget, ack: (result: SocketAck<{ left: true }>) => void) => void;
}
