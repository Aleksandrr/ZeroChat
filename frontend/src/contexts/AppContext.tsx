/**
 * AppContext - Composite provider
 * Combines all contexts in the correct order
 *
 * IMPORTANT: CallProvider (and CallOverlay) live INSIDE AppContent's
 * "verified" branch on purpose — CallProvider calls `useWebSocketContext()`
 * at its top, so it must only mount after WebSocketProvider has mounted.
 * Mounting CallProvider above AppProvider (as it was before) crashes the
 * whole app on /auth with "useWebSocketContext must be used within
 * WebSocketProvider" because AppContent short-circuits to <>{children}</>
 * for unauthenticated users, leaving WebSocketProvider out of the tree.
 */

import type React from 'react';
import { lazy,Suspense } from 'react';

import { SyncInviteHandler } from '@/components/sync/SyncInviteHandler';

import { AuthProvider, useAuth } from './AuthContext';
import { useCall } from './CallContext';
import { CallProvider } from './CallContext';
import { ChatProvider } from './ChatContext';
import { useGroupCall } from './GroupCallContext';
import { GroupCallProvider } from './GroupCallContext';
import { ImageGalleryProvider } from './ImageGalleryContext';
import { SignalProvider } from './SignalContext';
import { UIProvider } from './UIContext';
import { WebSocketProvider } from './WebSocketContext';

// RULES §10.2 — тяжёлые call-оверлеи ленивы: чанк грузится только когда
// звонок реально начался. Гейт-компоненты читают контекст (дёшево,
// контексты всё равно initial) и монтируют lazy-оверлей по состоянию —
// React.lazy сам по себе грузит чанк при первом рендере, поэтому простая
// замена на lazy() без гейта не убирает байты из initial payload.
const LazyCallOverlay = lazy(() =>
  import('@/components/chat/CallOverlay').then(m => ({ default: m.CallOverlay }))
);
const LazyGroupCallOverlay = lazy(() =>
  import('@/components/chat/GroupCallOverlay').then(m => ({ default: m.GroupCallOverlay }))
);

/** Монтирует call-оверлей только при активности звонка (иначе null). */
function CallOverlayGate() {
  const { callState, incomingCall } = useCall();
  if (callState === 'idle' && !incomingCall) return null;
  return (
    <Suspense fallback={null}>
      <LazyCallOverlay />
    </Suspense>
  );
}

/** Монтирует group-call-оверлей только в ringing/joining/active. */
function GroupCallOverlayGate() {
  const { groupCallState } = useGroupCall();
  if (groupCallState === 'idle' || groupCallState === 'ended') return null;
  return (
    <Suspense fallback={null}>
      <LazyGroupCallOverlay />
    </Suspense>
  );
}

export function AppProvider({ children }: { children: React.ReactNode }) {
  return (
    <AuthProvider onLogout={async () => undefined}>
      <AppContent>{children}</AppContent>
    </AuthProvider>
  );
}

function AppContent({ children }: { children: React.ReactNode }) {
  const { deviceNeedsVerification, isLoading, user } = useAuth();

  // If loading user data or device needs verification, don't render other contexts
  if (isLoading || !user || deviceNeedsVerification) {
    return <>{children}</>;
  }

  // If device is verified and user is loaded, render all contexts.
  // CallProvider/CallOverlay must be inside WebSocketProvider.
  return (
    <UIProvider>
      <SignalProvider>
        <WebSocketProvider>
          <ChatProvider>
            <ImageGalleryProvider>
              <GroupCallProvider>
                <CallProvider>
                  {/* Sync invite handler - listens for sync invites from new devices */}
                  <SyncInviteHandler />
                  {children}
                  <CallOverlayGate />
                </CallProvider>
                {/* Unified LiveKit group-call UI (ring + active grid) */}
                <GroupCallOverlayGate />
              </GroupCallProvider>
            </ImageGalleryProvider>
          </ChatProvider>
        </WebSocketProvider>
      </SignalProvider>
    </UIProvider>
  );
}
