/**
 * Screen-preview permission is scoped to one Snapleaf webContents at a time.
 * The live magnifier registers its annotation window only while it is open;
 * recording keeps its existing owner check.
 */
const displayCaptureIds = new Set<number>();

export function allowDisplayCapture(webContentsId: number): void {
  if (Number.isFinite(webContentsId)) displayCaptureIds.add(webContentsId);
}

export function revokeDisplayCapture(webContentsId: number): void {
  displayCaptureIds.delete(webContentsId);
}

export function isDisplayCaptureAllowed(webContentsId: number | null | undefined): boolean {
  return Boolean(webContentsId && displayCaptureIds.has(webContentsId));
}
