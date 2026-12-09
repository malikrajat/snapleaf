import type { RecordAudioDevice, RecordDeviceKind } from '@shared/recording';
import { audioDeviceLabel } from '@shared/recording';

export interface RecordingDeviceList {
  inputs: RecordAudioDevice[];
  outputs: RecordAudioDevice[];
  /** Labels are hidden until an audio permission has been granted at least once. */
  labelsVisible: boolean;
  monitorInput: RecordAudioDevice | null;
}

const EMPTY: RecordingDeviceList = {
  inputs: [],
  outputs: [],
  labelsVisible: false,
  monitorInput: null
};

function mapDevice(device: MediaDeviceInfo, kind: RecordDeviceKind): RecordAudioDevice {
  const fallback = kind === 'audioinput' ? 'Microphone' : 'Speakers';
  const isDefault = device.deviceId === 'default';
  return {
    deviceId: device.deviceId,
    label: isDefault ? 'System default' : audioDeviceLabel(device.label, fallback),
    kind,
    isDefault
  };
}

function dedupe(devices: RecordAudioDevice[]): RecordAudioDevice[] {
  const seen = new Set<string>();
  return devices.filter((device) => {
    if (seen.has(device.deviceId)) return false;
    seen.add(device.deviceId);
    return true;
  });
}

/** Enumerate inputs and outputs. Does not request a permission prompt. */
export async function listRecordingDevices(): Promise<RecordingDeviceList> {
  if (!navigator.mediaDevices?.enumerateDevices) return EMPTY;
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const inputs = dedupe(
      devices.filter((device) => device.kind === 'audioinput').map((device) => mapDevice(device, 'audioinput'))
    ).sort((left, right) => Number(right.isDefault) - Number(left.isDefault) || left.label.localeCompare(right.label));
    const outputs = dedupe(
      devices.filter((device) => device.kind === 'audiooutput').map((device) => mapDevice(device, 'audiooutput'))
    ).sort((left, right) => Number(right.isDefault) - Number(left.isDefault) || left.label.localeCompare(right.label));
    const labelsVisible = devices.some(
      (device) => device.kind === 'audioinput' && device.label.trim().length > 0
    );
    const monitorInput =
      inputs.find((device) => /monitor of|\.monitor\b|stereo mix|what u hear|loopback/i.test(device.label)) ??
      null;
    return { inputs, outputs, labelsVisible, monitorInput };
  } catch {
    return EMPTY;
  }
}

/**
 * Ask for audio access only when the user explicitly does. Stops the probe
 * tracks immediately so the OS indicator does not stay on before recording.
 */
export async function probeMicrophone(deviceId?: string): Promise<void> {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false
    },
    video: false
  });
  for (const track of stream.getTracks()) track.stop();
}

export function monitorDeviceFrom(devices: RecordingDeviceList): RecordAudioDevice | null {
  return devices.monitorInput;
}

export function watchRecordingDevices(onChange: () => void): () => void {
  if (!navigator.mediaDevices?.addEventListener) return () => undefined;
  let timer: number | null = null;
  const handler = () => {
    if (timer !== null) window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      timer = null;
      onChange();
    }, 350);
  };
  navigator.mediaDevices.addEventListener('devicechange', handler);
  return () => {
    navigator.mediaDevices.removeEventListener('devicechange', handler);
    if (timer !== null) window.clearTimeout(timer);
  };
}

export function mediaDeviceErrorMessage(error: unknown): string {
  if (error instanceof DOMException) {
    switch (error.name) {
      case 'NotAllowedError':
      case 'SecurityError':
        return 'Permission was denied by the operating system.';
      case 'NotFoundError':
        return 'No matching audio device was found.';
      case 'NotReadableError':
        return 'The device is busy in another app or not responding.';
      case 'OverconstrainedError':
        return 'The selected device is no longer available.';
      case 'AbortError':
        return 'The device was disconnected while opening.';
      default:
        return error.message || 'The audio device could not be opened.';
    }
  }
  return error instanceof Error ? error.message : String(error);
}
