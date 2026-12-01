import { useEffect, useState } from 'react';
import { getIdToken, type Auth } from 'firebase/auth';
import { io, type Socket } from 'socket.io-client';
import type { ClientToServerEvents, ServerToClientEvents } from '@talkgo/contracts';
import { socketUrl } from '../../config/env';

export function useWorkspacePresence(auth?: Auth, workspaceId?: string, viewerId?: string): Set<string> {
  const [onlineIds, setOnlineIds] = useState<Set<string>>(() => new Set());
  useEffect(() => {
    if (!auth || !workspaceId || !viewerId) return;
    const selectedWorkspaceId = workspaceId;
    let active = true;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let joinTimer: ReturnType<typeof setTimeout> | undefined;
    const socket: Socket<ServerToClientEvents, ClientToServerEvents> = io(socketUrl, {
      auth: (callback) => {
        const user = auth.currentUser;
        if (!user || user.uid !== viewerId) { callback({ token: '' }); return; }
        void getIdToken(user).then((token) => callback({ token }), () => callback({ token: '' }));
      },
    });
    function retryJoin() {
      if (!active || !socket.connected || joinTimer) return;
      joinTimer = setTimeout(() => { joinTimer = undefined; if (active && socket.connected) void join(); }, 1500);
    }
    async function join() {
      try {
        const result = await socket.timeout(10000).emitWithAck('presence:join', { workspaceId: selectedWorkspaceId });
        if (!active || !socket.connected) return;
        if (result.ok) setOnlineIds(new Set(result.data.onlineUserIds));
        else { setOnlineIds(new Set()); if (result.error.code === 'INTERNAL_ERROR') retryJoin(); }
      } catch { if (active) { setOnlineIds(new Set()); retryJoin(); } }
    }
    socket.on('connect', () => { void join(); });
    socket.on('presence:changed', (event) => {
      if (!active || event.workspaceId !== selectedWorkspaceId) return;
      setOnlineIds((current) => { const next = new Set(current); if (event.online) next.add(event.userId); else next.delete(event.userId); return next; });
    });
    socket.on('disconnect', (reason) => {
      setOnlineIds(new Set());
      if (joinTimer) clearTimeout(joinTimer);
      joinTimer = undefined;
      if (active && reason === 'io server disconnect') retryTimer = setTimeout(() => { if (active) socket.connect(); }, 1500);
    });
    socket.on('connect_error', () => setOnlineIds(new Set()));
    return () => { active = false; if (retryTimer) clearTimeout(retryTimer); if (joinTimer) clearTimeout(joinTimer); socket.disconnect(); setOnlineIds(new Set()); };
  }, [auth, workspaceId, viewerId]);
  return onlineIds;
}
