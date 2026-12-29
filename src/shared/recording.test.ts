import { describe, expect, it } from 'vitest';
import {
  DEFAULT_RECORDING_SETTINGS,
  fitGifOutput,
  fitRecordingOutput,
  formatSrtCaptions,
  gifFrameCount,
  normalizeRecordingSettings,
  parseSrtCaptions,
  pickRecordingMime,
  recordingBitrate,
  recordingContainerFor,
  recordingFormatForMime,
  recordingMimeCandidates,
  recordingOutputFor
} from './recording';

describe('recording settings', () => {
  it('defaults to MP4 with microphone audio', () => {
    const settings = normalizeRecordingSettings(null);
    expect(settings.format).toBe('mp4');
    expect(settings.audioSource).toBe('microphone');
    expect(settings.fps).toBe(30);
    expect(settings).toEqual(DEFAULT_RECORDING_SETTINGS);
  });

  it('accepts valid saved values and repairs invalid ones', () => {
    const settings = normalizeRecordingSettings({
      format: 'webm',
      quality: '720p',
      fps: 60,
      audioSource: 'both',
      micDeviceId: 'mic-1',
      micDeviceLabel: 'Jabra Speak 750',
      directory: 'D:/Videos',
      micPermissionGranted: true
    });
    expect(settings.format).toBe('webm');
    expect(settings.quality).toBe('720p');
    expect(settings.fps).toBe(60);
    expect(settings.audioSource).toBe('both');

    const gif = normalizeRecordingSettings({ format: 'gif' });
    expect(gif.format).toBe('gif');

    const repaired = normalizeRecordingSettings({
      format: 'avi',
      quality: '4k',
      fps: 120,
      audioSource: 'camera'
    });
    expect(repaired.format).toBe('mp4');
    expect(repaired.quality).toBe('source');
    expect(repaired.fps).toBe(30);
    expect(repaired.audioSource).toBe('microphone');

    const effects = normalizeRecordingSettings({
      cameraBubble: true,
      cameraPosition: 'top-left',
      cursorEmphasis: true,
      clickHighlights: true,
      captionLanguage: 'hi'
    });
    expect(effects.cameraBubble).toBe(true);
    expect(effects.cameraPosition).toBe('top-left');
    expect(effects.cursorEmphasis).toBe(true);
    expect(effects.clickHighlights).toBe(true);
    expect(effects.captionLanguage).toBe('hi');
    expect(normalizeRecordingSettings({ cameraPosition: 'sideways' }).cameraPosition).toBe(
      'bottom-right'
    );
  });

  it('parses local SRT captions and round-trips them back to SRT', () => {
    const srt = [
      '1',
      '00:00:01,000 --> 00:00:03,500',
      'Hello <i>local</i> captions',
      '',
      '2',
      '00:00:04,250 --> 00:00:05,000',
      'Second line'
    ].join('\n');
    const cues = parseSrtCaptions(srt);
    expect(cues).toHaveLength(2);
    expect(cues[0]).toMatchObject({
      startMs: 1000,
      endMs: 3500,
      text: 'Hello local captions'
    });
    const formatted = formatSrtCaptions(cues);
    expect(formatted).toContain('00:00:01,000 --> 00:00:03,500');
    expect(parseSrtCaptions(formatted)).toHaveLength(2);
  });

  it('records GIF through MP4 and marks it as a GIF output', () => {
    expect(recordingContainerFor('gif')).toBe('mp4');
    expect(recordingContainerFor('webm')).toBe('webm');
    expect(recordingOutputFor('gif')).toBe('gif');
    expect(recordingOutputFor('mp4')).toBe('video');
  });
});

describe('recording codec selection', () => {
  it('prefers H.264 + AAC for MP4 with audio', () => {
    const candidates = recordingMimeCandidates('mp4', true);
    expect(candidates[0]).toContain('video/mp4');
    expect(candidates[0]).toContain('avc1');
    expect(candidates[0]).toContain('mp4a.40.2');
    expect(candidates.at(-1)).toBe('video/mp4');
  });

  it('omits the audio codec for video-only recordings', () => {
    const candidates = recordingMimeCandidates('webm', false);
    expect(candidates[0]).toBe('video/webm;codecs=vp9');
    expect(candidates.some((item) => item.includes('opus'))).toBe(false);
  });

  it('picks the first supported candidate and returns null otherwise', () => {
    const supported = new Set(['video/webm;codecs=vp8,opus']);
    expect(
      pickRecordingMime('webm', true, (type) => supported.has(type))
    ).toBe('video/webm;codecs=vp8,opus');
    expect(pickRecordingMime('mp4', true, () => false)).toBeNull();
  });

  it('maps a mime type back to its container', () => {
    expect(recordingFormatForMime('video/mp4;codecs="avc1,mp4a.40.2"')).toBe('mp4');
    expect(recordingFormatForMime('video/webm;codecs=vp9,opus')).toBe('webm');
  });
});

describe('recording geometry', () => {
  it('respects the source scale factor and never upscales', () => {
    expect(fitRecordingOutput({ width: 700, height: 460 }, 1.25, 'source')).toEqual({
      width: 876,
      height: 576
    });
    expect(fitRecordingOutput({ width: 320, height: 240 }, 1, '1080p')).toEqual({
      width: 320,
      height: 240
    });
  });

  it('fits wide and tall regions inside the quality bound', () => {
    const wide = fitRecordingOutput({ width: 1920, height: 1080 }, 2, '1080p');
    expect(Math.max(wide.width, wide.height)).toBe(1920);
    expect(wide.width % 2).toBe(0);
    expect(wide.height % 2).toBe(0);

    const tall = fitRecordingOutput({ width: 1080, height: 1920 }, 2, '720p');
    expect(Math.max(tall.width, tall.height)).toBe(1280);
    expect(tall.width % 2).toBe(0);
    expect(tall.height % 2).toBe(0);
  });

  it('keeps bitrate inside a practical range', () => {
    expect(recordingBitrate(640, 360, 30)).toBeGreaterThanOrEqual(2_500_000);
    expect(recordingBitrate(7680, 4320, 60)).toBeLessThanOrEqual(40_000_000);
  });

  it('fits GIF output to 960 px wide and even dimensions', () => {
    expect(fitGifOutput(1920, 1080)).toEqual({ width: 960, height: 540, scale: 0.5 });
    expect(fitGifOutput(320, 240)).toEqual({ width: 320, height: 240, scale: 1 });
    const tall = fitGifOutput(1080, 1920);
    expect(tall.width).toBe(960);
    expect(tall.width % 2).toBe(0);
    expect(tall.height % 2).toBe(0);
  });

  it('caps GIF sampling at sixty seconds', () => {
    expect(gifFrameCount(2_500)).toBe(25);
    expect(gifFrameCount(120_000)).toBe(600);
    expect(gifFrameCount(0)).toBe(1);
  });
});
