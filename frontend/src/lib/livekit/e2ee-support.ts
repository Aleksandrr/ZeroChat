/**
 * Insertable-streams E2EE support probe — standalone light module.
 *
 * Extracted from GroupCallManager.ts (bundle-budget iteration 2026-12-22):
 * the probe is a pure WebRTC capability check with zero livekit-client
 * imports, but living in the heavy module dragged CallManager.ts (1:1
 * engine) — and through it the whole call stack — into the initial
 * payload graph. Both call engines now import it from HERE.
 *
 * EXPORTED history (iter58): CallManager (1:1 engine) reuses the same
 * probe — the iter57 bugfix must not drift between the two call engines.
 */
export function e2eeSupported(): boolean {
  // BUGFIX (iter57, found by live E2E): the receiver probe used
  // Object.getPrototypeOf(RTCRtpReceiver) — that is Function.prototype
  // (the constructor's own prototype), which never carries
  // createEncodedStreams. The method lives on RTCRtpReceiver.prototype
  // (the prototype of INSTANCES). The old probe made e2eeSupported()
  // return false in EVERY browser, so group calls silently degraded to
  // unencrypted media with a warning toast — E2EE never actually armed.
  const senderTransformSupported =
    typeof RTCRtpSender !== 'undefined' &&
    'createEncodedStreams' in RTCRtpSender.prototype;
  const receiverTransformSupported =
    typeof RTCRtpReceiver !== 'undefined' &&
    'createEncodedStreams' in RTCRtpReceiver.prototype;
  return senderTransformSupported && receiverTransformSupported;
}
