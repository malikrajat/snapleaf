import { parentPort } from 'node:worker_threads';
import { optimizePngBuffer } from './png-optimize';

interface OptimizeRequest {
  id: number;
  input: Uint8Array;
}

interface OptimizeResponse {
  id: number;
  ok: boolean;
  output?: Uint8Array;
  error?: string;
}

if (!parentPort) {
  throw new Error('PNG optimizer worker requires a parent port');
}

const port = parentPort;
port.on('message', (message: OptimizeRequest) => {
  try {
    const input = Buffer.from(message.input.buffer, message.input.byteOffset, message.input.byteLength);
    const output = optimizePngBuffer(input);
    const response: OptimizeResponse = { id: message.id, ok: true, output };
    port.postMessage(response);
  } catch (error) {
    const response: OptimizeResponse = {
      id: message.id,
      ok: false,
      error: error instanceof Error ? error.message : String(error)
    };
    port.postMessage(response);
  }
});
