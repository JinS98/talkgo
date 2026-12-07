import { signOut, type Auth } from 'firebase/auth';
import { deleteToken, getMessaging, getToken, isSupported } from 'firebase/messaging';
import { getFunctions, httpsCallable } from 'firebase/functions';
import { useDemoChatStore } from '../chat/useDemoChatStore';
import { useLiveChatStore } from '../chat/useLiveChatStore';
import { useWorkspaceNavigationStore } from '../../store/useWorkspaceNavigationStore';

export async function signOutAndReset(auth: Auth): Promise<void> {
  try {
    if (await isSupported()) {
      const messaging = getMessaging(auth.app);
      const token = await getToken(messaging);
      if (token) await httpsCallable(getFunctions(auth.app, 'asia-northeast3'), 'removePushSubscription')({ token });
      await deleteToken(messaging);
    }
  } catch {
    // A failed cleanup must not prevent sign-out; the server removes invalid FCM tokens after delivery attempts.
  }
  await signOut(auth);
  useWorkspaceNavigationStore.getState().resetNavigation();
  useDemoChatStore.getState().resetChat();
  useLiveChatStore.getState().resetChat();
}
