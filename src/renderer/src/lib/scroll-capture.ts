import type { CaptureFrame, SelectionRect } from '@shared/types';
import { findVerticalScroll } from '@shared/scroll-stitch';
import { api } from './api';

export const SCROLL_MAX_WIDTH = 1600;
export const SCROLL_MAX_HEIGHT = 24_000;

export interface ScrollProgress {
  frames: number;
  height: number;
  status: string;
}

export interface ScrollFinishedImage {
  dataUrl: string;
  width: number;
  height: number;
  truncated: boolean;
}

export interface ScrollCaptureOptions {
  displayId: number;
  region: SelectionRect;
  onProgress(progress: ScrollProgress): void;
  onError(message: string): void;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

/**
 * Samples the selected screen rectangle while the user scrolls and appends only
 * the newly revealed rows. The output width is capped so a very long page still
 * fits inside a Chromium canvas.
 */
export class ScrollCaptureSession {
  private active = false;
  private loopPromise: Promise<void> | null = null;
  private output: HTMLCanvasElement | null = null;
  private outputContext: CanvasRenderingContext2D | null = null;
  private frameCanvas: HTMLCanvasElement | null = null;
  private frameContext: CanvasRenderingContext2D | null = null;
  private previous: Uint8ClampedArray | null = null;
  private currentHeight = 0;
  private outputWidth = 0;
  private outputHeight = 0;
  private frames = 0;
  private misses = 0;
  private lastAcceptedAt = 0;
  private truncated = false;

  constructor(private readonly options: ScrollCaptureOptions) {}

  get isActive(): boolean {
    return this.active;
  }

  start(): void {
    if (this.active || this.loopPromise) return;
    this.active = true;
    this.lastAcceptedAt = performance.now();
    this.options.onProgress({
      frames: 0,
      height: 0,
      status: 'Capturing the first view… start at the top of the page.'
    });
    this.loopPromise = this.loop();
  }

  async finish(): Promise<ScrollFinishedImage> {
    this.active = false;
    await this.loopPromise;
    this.loopPromise = null;
    if (!this.output || !this.outputContext || this.currentHeight <= 0) {
      this.releaseCanvases();
      throw new Error('No page frames were captured. Scroll inside the selection and try again.');
    }
    const finalCanvas = document.createElement('canvas');
    finalCanvas.width = this.outputWidth;
    finalCanvas.height = this.currentHeight;
    const context = finalCanvas.getContext('2d');
    if (!context) throw new Error('The full-page image could not be created.');
    context.drawImage(this.output, 0, 0, this.outputWidth, this.currentHeight, 0, 0, this.outputWidth, this.currentHeight);
    const dataUrl = finalCanvas.toDataURL('image/png');
    // Release the multi-megabyte stitching canvases as soon as the PNG data
    // URL exists; the caller no longer needs the session's backing stores.
    this.releaseCanvases();
    return {
      dataUrl,
      width: this.outputWidth,
      height: this.currentHeight,
      truncated: this.truncated
    };
  }

  async cancel(): Promise<void> {
    this.active = false;
    await this.loopPromise;
    this.loopPromise = null;
    this.releaseCanvases();
  }

  private releaseCanvases(): void {
    for (const canvas of [this.output, this.frameCanvas]) {
      if (!canvas) continue;
      canvas.width = 0;
      canvas.height = 0;
    }
    this.output = null;
    this.outputContext = null;
    this.frameCanvas = null;
    this.frameContext = null;
    this.previous = null;
    this.currentHeight = 0;
  }

  private async loop(): Promise<void> {
    while (this.active) {
      const startedAt = performance.now();
      try {
        const frame = await api.capture.frame({
          displayId: this.options.displayId,
          region: this.options.region
        });
        if (!this.active) break;
        await this.addFrame(frame);
      } catch (error) {
        if (!this.active) break;
        this.active = false;
        this.options.onError(
          `Full-page capture stopped: ${error instanceof Error ? error.message : String(error)}`
        );
        break;
      }
      const elapsed = performance.now() - startedAt;
      if (this.active) await delay(Math.max(80, 140 - elapsed));
    }
  }

  private async addFrame(frame: CaptureFrame): Promise<void> {
    const image = new Image();
    image.src = frame.dataUrl;
    await image.decode().catch(() => {
      throw new Error('A captured frame could not be decoded.');
    });
    if (!image.naturalWidth || !image.naturalHeight) throw new Error('A captured frame was empty.');

    if (!this.output) {
      this.outputWidth = Math.max(2, Math.min(SCROLL_MAX_WIDTH, image.naturalWidth));
      this.outputHeight = Math.max(2, Math.round((image.naturalHeight * this.outputWidth) / image.naturalWidth));
      this.frameCanvas = document.createElement('canvas');
      this.frameCanvas.width = this.outputWidth;
      this.frameCanvas.height = this.outputHeight;
      this.frameContext = this.frameCanvas.getContext('2d', { willReadFrequently: true });
      if (!this.frameContext) throw new Error('The recording canvas could not be created.');
      this.output = document.createElement('canvas');
      this.output.width = this.outputWidth;
      this.output.height = this.outputHeight;
      this.outputContext = this.output.getContext('2d', { willReadFrequently: true });
      if (!this.outputContext) throw new Error('The full-page canvas could not be created.');
      this.frameContext.drawImage(image, 0, 0, this.outputWidth, this.outputHeight);
      this.outputContext.drawImage(image, 0, 0, this.outputWidth, this.outputHeight);
      this.currentHeight = this.outputHeight;
      this.frames = 1;
      this.previous = this.frameContext.getImageData(0, 0, this.outputWidth, this.outputHeight).data;
      this.options.onProgress({
        frames: this.frames,
        height: this.currentHeight,
        status: 'Scroll down inside the selection. New parts are stitched automatically.'
      });
      return;
    }

    const context = this.frameContext;
    if (!context || !this.output || !this.previous) return;
    context.clearRect(0, 0, this.outputWidth, this.outputHeight);
    context.drawImage(image, 0, 0, this.outputWidth, this.outputHeight);
    const current = context.getImageData(0, 0, this.outputWidth, this.outputHeight).data;
    const shift = findVerticalScroll(this.previous, current, this.outputWidth, this.outputHeight);

    if (shift === null) {
      this.misses += 1;
      if (this.misses === 6 || (this.misses % 20 === 0 && performance.now() - this.lastAcceptedAt > 3500)) {
        this.options.onProgress({
          frames: this.frames,
          height: this.currentHeight,
          status: 'Waiting for movement — scroll slowly so enough of the page overlaps.'
        });
      }
      return;
    }
    if (shift === 0) {
      this.previous = current;
      this.misses += 1;
      if (this.misses % 30 === 0) {
        this.options.onProgress({
          frames: this.frames,
          height: this.currentHeight,
          status: 'Waiting for the page to move…'
        });
      }
      return;
    }

    const available = SCROLL_MAX_HEIGHT - this.currentHeight;
    const append = Math.min(shift, available);
    if (append > 0) {
      this.ensureOutputHeight(this.currentHeight + append);
      const outputContext = this.outputContext;
      if (!outputContext) throw new Error('The full-page canvas is not ready.');
      outputContext.drawImage(
        this.frameCanvas!,
        0,
        this.outputHeight - append,
        this.outputWidth,
        append,
        0,
        this.currentHeight,
        this.outputWidth,
        append
      );
      this.currentHeight += append;
      this.frames += 1;
      this.lastAcceptedAt = performance.now();
      this.misses = 0;
      this.previous = current;
      this.options.onProgress({
        frames: this.frames,
        height: this.currentHeight,
        status: 'Page is stitching. Keep scrolling; press Finish when the whole page is captured.'
      });
    }
    if (append < shift || this.currentHeight >= SCROLL_MAX_HEIGHT) {
      this.truncated = true;
      this.active = false;
      this.options.onProgress({
        frames: this.frames,
        height: this.currentHeight,
        status: 'Reached the maximum capture height. Press Finish to keep this part of the page.'
      });
    }
  }

  private ensureOutputHeight(needed: number): void {
    const canvas = this.output;
    if (!canvas || canvas.height >= needed) return;
    const height = Math.min(SCROLL_MAX_HEIGHT, Math.max(needed, canvas.height * 2));
    const grown = document.createElement('canvas');
    grown.width = canvas.width;
    grown.height = height;
    const context = grown.getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('The full-page canvas could not grow.');
    context.drawImage(canvas, 0, 0);
    canvas.width = 0;
    canvas.height = 0;
    this.output = grown;
    this.outputContext = context;
  }
}
