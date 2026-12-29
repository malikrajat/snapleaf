import { describe, expect, it } from 'vitest';
import { allowMediaPermissionCheck, allowMediaPermissionRequest } from './media-policy';

const base = {
  displayCaptureAllowed: false,
  audioAllowed: false,
  recordingOwner: false
};

describe('media permission policy', () => {
  it('allows camera video only for the active recording owner', () => {
    expect(allowMediaPermissionRequest(['video'], { ...base, recordingOwner: true })).toBe(true);
    expect(allowMediaPermissionRequest(['video'], { ...base, audioAllowed: true })).toBe(false);
    expect(allowMediaPermissionRequest(['video'], base)).toBe(false);
    expect(allowMediaPermissionCheck('video', { ...base, recordingOwner: true })).toBe(true);
    expect(allowMediaPermissionCheck('video', { ...base, displayCaptureAllowed: true })).toBe(true);
  });

  it('keeps live-annotation magnifier screen-preview video working', () => {
    const magnifier = { ...base, displayCaptureAllowed: true };
    expect(allowMediaPermissionRequest(['video'], magnifier)).toBe(true);
    expect(allowMediaPermissionCheck('video', magnifier)).toBe(true);
    expect(allowMediaPermissionRequest(['audio'], magnifier)).toBe(false);
  });

  it('allows microphone audio for the owner or an explicit probe window', () => {
    expect(allowMediaPermissionRequest(['audio'], { ...base, recordingOwner: true })).toBe(true);
    expect(allowMediaPermissionRequest(['audio'], { ...base, audioAllowed: true })).toBe(true);
    expect(allowMediaPermissionCheck('audio', { ...base, audioAllowed: true })).toBe(true);
    expect(allowMediaPermissionRequest(['audio'], base)).toBe(false);
  });

  it('rejects mixed, empty and unknown media requests', () => {
    const all = { displayCaptureAllowed: true, audioAllowed: true, recordingOwner: true };
    expect(allowMediaPermissionRequest([], all)).toBe(false);
    expect(allowMediaPermissionRequest(['video', 'audio'], all)).toBe(false);
    expect(allowMediaPermissionRequest(['unknown'], all)).toBe(false);
    expect(allowMediaPermissionCheck(undefined, all)).toBe(false);
    expect(allowMediaPermissionCheck('unknown', all)).toBe(false);
  });
});
