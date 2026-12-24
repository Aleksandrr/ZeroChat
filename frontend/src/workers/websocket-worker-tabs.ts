/**
 * Tab registry, per-subscriber broadcast and the short-lived message buffer
 * for the WebSocket SharedWorker. Decomposed from websocket.worker.ts
 * (RULES.md §1.11).
 */

import { uuid } from '@/lib/utils/uuid';

import type { TabConnection, WorkerServerMessage } from './websocket-worker-protocol';

// Message buffer configuration for race condition fix
const MESSAGE_BUFFER_SIZE = 50;
const MESSAGE_BUFFER_TTL = 5000; // 5 seconds

export const tabs = new Map<string, TabConnection>();

// Message buffer for race condition fix
interface BufferedMessage {
  eventType: string;
  data: unknown;
  timestamp: number;
}
let messageBuffer: BufferedMessage[] = [];

// ==================== Utility Functions ====================

export function generateTabId(): string {
  return `tab-${uuid()}`;
}

// ==================== Message Buffer ====================

/**
 * Add a message to the buffer
 */
function addToBuffer(eventType: string, data: unknown): void {
  const now = Date.now();
  
  // Add new message
  messageBuffer.push({
    eventType,
    data,
    timestamp: now,
  });
  
  // Clean up old messages (TTL)
  messageBuffer = messageBuffer.filter(
    (msg) => now - msg.timestamp < MESSAGE_BUFFER_TTL
  );
  
  // Enforce size limit (keep most recent)
  if (messageBuffer.length > MESSAGE_BUFFER_SIZE) {
    messageBuffer = messageBuffer.slice(-MESSAGE_BUFFER_SIZE);
  }
}

/**
 * Get buffered messages matching the specified event types
 */
export function getBufferedMessages(eventTypes: string[]): WorkerServerMessage[] {
  const now = Date.now();
  
  return messageBuffer
    .filter((msg) => {
      // Check TTL
      if (now - msg.timestamp >= MESSAGE_BUFFER_TTL) {
        return false;
      }
      // Check if event type matches requested subscriptions
      return eventTypes.includes(msg.eventType) || eventTypes.includes('*');
    })
    .map((msg) => ({
      type: 'message' as const,
      payload: msg.data,
    }));
}

export function broadcast(message: WorkerServerMessage): void {
  tabs.forEach((tab) => {
    try {
      tab.port.postMessage(message);
    } catch (error) {
      console.error('[SharedWorker] Failed to send message to tab:', error);
      tabs.delete(tab.tabId);
    }
  });
}

export function broadcastToSubscribers(eventType: string, data: unknown): void {
  // Add to buffer for new subscribers (race condition fix)
  addToBuffer(eventType, data);
  
  tabs.forEach((tab) => {
    if (tab.subscriptions.has(eventType) || tab.subscriptions.has('*')) {
      try {
        // Send the original message structure from server directly
        // data is already { type, payload, timestamp, ... } from server
        tab.port.postMessage({
          type: 'message',
          payload: data,
        });
      } catch (error) {
        console.error('[SharedWorker] Failed to send to subscriber:', error);
        tabs.delete(tab.tabId);
      }
    }
  });
}
