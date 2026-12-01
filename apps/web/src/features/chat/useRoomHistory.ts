import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { Auth } from 'firebase/auth';
import { getFirestore } from 'firebase/firestore';
import type { RoomTarget } from '@talkgo/contracts';
import { collectMessagePages, fetchMessagePage, type MessageCursor } from './messageHistory';
import { useLiveChatStore, type LiveChatMessage } from './useLiveChatStore';

function readableHistoryError(cause: unknown): string {
  const code = cause && typeof cause === 'object' && 'code' in cause ? String(cause.code) : '';
  if (code === 'permission-denied') return '이 대화를 볼 권한이 없습니다. 워크스페이스 멤버십을 확인해 주세요.';
  if (code === 'unavailable') return '대화 기록 서버에 연결할 수 없습니다. 연결 후 다시 시도해 주세요.';
  return '이전 대화를 불러오지 못했습니다. 다시 시도해 주세요.';
}

export function useRoomHistory(
  auth: Auth,
  target: RoomTarget,
  roomKey: string,
  messages: LiveChatMessage[],
  scrollRef: RefObject<HTMLDivElement | null>,
  focusedMessageId?: string | null,
) {
  const [loading, setLoading] = useState(true);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [error, setError] = useState('');
  const cursorRef = useRef<MessageCursor | undefined>(undefined);
  const cursorRoomRef = useRef('');
  const refreshPromiseRef = useRef<Promise<void> | null>(null);
  const refreshAgainRef = useRef(false);
  const generationRef = useRef(0);
  const atBottomRef = useRef(!focusedMessageId);
  const anchorRef = useRef<{ height: number; top: number } | null>(null);
  const mergeHistory = useLiveChatStore((state) => state.mergeHistory);
  const reconcileHistory = useLiveChatStore((state) => state.reconcileHistory);

  useLayoutEffect(() => {
    if (cursorRoomRef.current === roomKey) return;
    cursorRoomRef.current = roomKey;
    generationRef.current += 1;
    cursorRef.current = undefined;
    anchorRef.current = null;
    atBottomRef.current = !focusedMessageId;
    setHasMore(false);
    setLoadingOlder(false);
    setError('');
  }, [focusedMessageId, roomKey]);

  useLayoutEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    const anchor = anchorRef.current;
    if (anchor) {
      element.scrollTop = anchor.top + element.scrollHeight - anchor.height;
      anchorRef.current = null;
    } else if (atBottomRef.current) {
      element.scrollTop = element.scrollHeight;
    }
  }, [messages, scrollRef]);

  const onScroll = useCallback(() => {
    const element = scrollRef.current;
    if (element) atBottomRef.current = element.scrollHeight - element.scrollTop - element.clientHeight < 100;
  }, [scrollRef]);

  const refresh = useCallback(function run(): Promise<void> {
    if (refreshPromiseRef.current) {
      refreshAgainRef.current = true;
      return refreshPromiseRef.current;
    }
    const generation = generationRef.current;
    const task = (async () => {
      setLoading(true);
      setError('');
      try {
        const anchors = useLiveChatStore.getState().historyAnchorsByRoom;
        const knownAnchor = Object.hasOwn(anchors, roomKey) ? anchors[roomKey] : undefined;
        const page = await collectMessagePages((after) => {
          if (generation !== generationRef.current) throw new Error('대화방이 변경되었습니다.');
          return fetchMessagePage(getFirestore(auth.app), target, after);
        }, knownAnchor, focusedMessageId);
        if (generation !== generationRef.current) return;
        reconcileHistory(roomKey, page.messages, page.newestMessageId);
        if (!cursorRef.current) {
          cursorRef.current = page.cursor;
          setHasMore(page.hasMore);
        }
      } catch (cause) {
        if (generation === generationRef.current) setError(readableHistoryError(cause));
      } finally {
        if (generation === generationRef.current) setLoading(false);
      }
    })();
    refreshPromiseRef.current = task;
    void task.finally(() => {
      if (refreshPromiseRef.current !== task) return;
      refreshPromiseRef.current = null;
      if (refreshAgainRef.current && generation === generationRef.current) {
        refreshAgainRef.current = false;
        void run();
      }
    });
    return task;
  }, [auth.app, focusedMessageId, reconcileHistory, roomKey, target]);

  const loadOlder = useCallback(async () => {
    const cursor = cursorRef.current;
    if (!cursor || !hasMore || loadingOlder) return;
    const element = scrollRef.current;
    if (element) anchorRef.current = { height: element.scrollHeight, top: element.scrollTop };
    const generation = generationRef.current;
    setLoadingOlder(true);
    setError('');
    try {
      const page = await fetchMessagePage(getFirestore(auth.app), target, cursor);
      if (generation !== generationRef.current) return;
      mergeHistory(roomKey, page.messages);
      cursorRef.current = page.cursor;
      setHasMore(page.hasMore);
    } catch (cause) {
      if (generation === generationRef.current) {
        anchorRef.current = null;
        setError(readableHistoryError(cause));
      }
    } finally {
      if (generation === generationRef.current) setLoadingOlder(false);
    }
  }, [auth.app, hasMore, loadingOlder, mergeHistory, roomKey, scrollRef, target]);

  useEffect(() => {
    void refresh();
    return () => { generationRef.current += 1; refreshPromiseRef.current = null; refreshAgainRef.current = false; };
  }, [refresh]);

  return { loading, loadingOlder, hasMore, error, refresh, loadOlder, onScroll };
}
