/**
 * Pure media permission decisions for the recording, live-annotation and
 * settings windows. Kept free of Electron imports so the matrix is unit-tested.
 */
export interface MediaPermissionContext {
  /** The window has a scoped screen-preview grant (recording overlay or live magnifier). */
  displayCaptureAllowed: boolean;
  /** The window may open audio input (recording owner or explicit microphone probe). */
  audioAllowed: boolean;
  /** The window owns the currently active recording session. */
  recordingOwner: boolean;
}

export function allowMediaPermissionRequest(
  mediaTypes: readonly string[],
  context: MediaPermissionContext
): boolean {
  if (mediaTypes.length === 0) return false;
  const wantsVideo = mediaTypes.includes('video');
  const wantsAudio = mediaTypes.includes('audio');
  if (wantsVideo && wantsAudio) return false;
  if (wantsVideo) {
    return (
      mediaTypes.every((type) => type === 'video') &&
      (context.displayCaptureAllowed || context.recordingOwner)
    );
  }
  if (wantsAudio) {
    return (
      mediaTypes.every((type) => type === 'audio') &&
      (context.audioAllowed || context.recordingOwner)
    );
  }
  return false;
}

export function allowMediaPermissionCheck(
  mediaType: string | undefined,
  context: MediaPermissionContext
): boolean {
  if (mediaType === 'video') return context.displayCaptureAllowed || context.recordingOwner;
  if (mediaType === 'audio') return context.audioAllowed || context.recordingOwner;
  return false;
}
