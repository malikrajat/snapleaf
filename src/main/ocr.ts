import { app, BrowserWindow, clipboard, dialog, shell } from 'electron';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  OcrLanguage,
  OcrLanguageReport,
  OcrRecognizeRequest,
  OcrRecognizeResult,
  OcrSaveRequest,
  SaveResult
} from '../shared/types';
import { formatFilename, sanitizeFilename } from '../shared/format';
import { parseDataUrl } from './data-url';
import { rememberRevealPath } from './path-access';
import type { SettingsStore } from './settings-store';
import { log } from './logger';

/**
 * Windows ships a fast, fully offline OCR engine with the operating system.
 * The renderer already has the selected pixels, so the main process only needs
 * to hand them to Media.Ocr and return the recognised lines.
 *
 * The small PowerShell bridge lives in resources/ocr-windows.ps1 so it is
 * inspectable and is copied outside the asar archive by electron-builder.
 * Results are written to a UTF-8 file rather than stdout because Windows
 * PowerShell's redirected console encoding is not reliable for text in every
 * language.
 */
function windowsOcrScriptPath(): string {
  return app.isPackaged
    ? join(process.resourcesPath, 'ocr-windows.ps1')
    : join(app.getAppPath(), 'resources', 'ocr-windows.ps1');
}

interface OcrScriptPayload {
  ok?: boolean;
  error?: string;
  languages?: OcrLanguage[];
  defaultTag?: string | null;
  text?: string;
  lines?: string[];
  language?: string;
  languageName?: string;
}

interface ProcessResult {
  stdout: string;
  stderr: string;
}

const TESSERACT_LANGUAGE_NAMES: Record<string, string> = {
  ara: 'Arabic',
  ben: 'Bengali',
  chi_sim: 'Chinese (Simplified)',
  chi_tra: 'Chinese (Traditional)',
  deu: 'German',
  eng: 'English',
  fas: 'Persian',
  fil: 'Filipino',
  fra: 'French',
  guj: 'Gujarati',
  heb: 'Hebrew',
  hin: 'Hindi',
  ind: 'Indonesian',
  ita: 'Italian',
  jpn: 'Japanese',
  kan: 'Kannada',
  kor: 'Korean',
  mal: 'Malayalam',
  mar: 'Marathi',
  msa: 'Malay',
  nld: 'Dutch',
  pan: 'Punjabi',
  pol: 'Polish',
  por: 'Portuguese',
  rus: 'Russian',
  spa: 'Spanish',
  tam: 'Tamil',
  tel: 'Telugu',
  tha: 'Thai',
  tur: 'Turkish',
  ukr: 'Ukrainian',
  urd: 'Urdu',
  vie: 'Vietnamese'
};

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

const LANGUAGE_TAG_PATTERN = /^[A-Za-z0-9_-]{1,35}$/;

function validateLanguage(value: unknown): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string') throw new Error('Invalid OCR language');
  const trimmed = value.trim();
  if (!LANGUAGE_TAG_PATTERN.test(trimmed)) throw new Error('Invalid OCR language');
  return trimmed;
}

/** Keep the OCR line breaks, but drop Windows/PowerShell carriage returns. */
function normalizeText(value: string): string {
  return value
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+$/gm, '')
    .trim();
}

function runProcess(
  command: string,
  args: string[],
  timeoutMs: number,
  extraEnv: NodeJS.ProcessEnv = {}
): Promise<ProcessResult> {
  return new Promise((resolve, reject) => {
    execFile(
      command,
      args,
      {
        timeout: timeoutMs,
        windowsHide: true,
        maxBuffer: 32 * 1024 * 1024,
        env: { ...process.env, ...extraEnv }
      },
      (error, stdout, stderr) => {
        if (error) {
          const detail = stderr?.trim() || error.message;
          reject(new Error(detail));
          return;
        }
        resolve({ stdout: stdout ?? '', stderr: stderr ?? '' });
      }
    );
  });
}

export class OcrService {
  constructor(private readonly settings: SettingsStore) {}

  /**
   * List the languages this machine can actually recognise. On Windows these
   * are the installed OCR language packs; elsewhere they come from a local
   * Tesseract installation. Nothing is downloaded.
   */
  async languages(): Promise<OcrLanguageReport> {
    if (process.platform === 'win32') {
      try {
        const payload = await this.windowsScript('languages');
        if (!payload.ok) throw new Error(payload.error || 'Windows OCR is unavailable');
        const languages = (Array.isArray(payload.languages) ? payload.languages : [])
          .filter(
            (language): language is OcrLanguage =>
              Boolean(language) &&
              typeof language.tag === 'string' &&
              typeof language.name === 'string'
          )
          .map((language) => ({ tag: language.tag, name: language.name }));
        return {
          platform: process.platform,
          supported: languages.length > 0,
          languages,
          defaultTag: payload.defaultTag ?? languages[0]?.tag ?? null,
          note: languages.length
            ? 'Uses the Windows OCR language packs installed on this PC. Add more in Windows language settings.'
            : 'Windows has no OCR language installed. Add a language in Settings > Time & language > Language & region, then try again.'
        };
      } catch (error) {
        log.warn('Could not list Windows OCR languages', { error: errorMessage(error) });
        return {
          platform: process.platform,
          supported: false,
          languages: [],
          defaultTag: null,
          note: `Windows OCR could not start: ${errorMessage(error)}`
        };
      }
    }
    return this.tesseractLanguages();
  }

  async recognize(request: OcrRecognizeRequest): Promise<OcrRecognizeResult> {
    if (!request || typeof request !== 'object') throw new Error('Invalid OCR request');
    const { buffer } = parseDataUrl(request.dataUrl);
    if (!buffer.byteLength) throw new Error('The selected area is empty');
    const language = validateLanguage(request.language);
    if (process.platform === 'win32') {
      const payload = await this.windowsScript('recognize', language, buffer);
      if (!payload.ok) throw new Error(payload.error || 'Windows OCR could not read this image');
      const rawLines = Array.isArray(payload.lines) ? payload.lines.map(String) : [];
      const text = normalizeText(payload.text ?? rawLines.join('\n'));
      return {
        text,
        lines: text ? text.split('\n') : rawLines,
        language: payload.language ?? language ?? '',
        languageName: payload.languageName ?? payload.language ?? 'Windows OCR'
      };
    }
    return this.tesseractRecognize(buffer, language);
  }

  copyText(text: string): void {
    clipboard.writeText(text);
  }

  async saveText(
    request: OcrSaveRequest,
    parent?: BrowserWindow | null
  ): Promise<SaveResult> {
    if (!request || typeof request.text !== 'string') throw new Error('No text to save');
    if (request.text.length > 4_000_000) throw new Error('The extracted text is too large to save');
    const settings = this.settings.get();
    const directory = settings.save.directory || join(app.getPath('pictures'), 'Snapleaf');
    mkdirSync(directory, { recursive: true });
    const base = sanitizeFilename(
      request.suggestedName || `${formatFilename(settings.save.filenamePattern)} text`
    );
    let candidate = join(directory, `${base}.txt`);
    let counter = 2;
    while (existsSync(candidate) && counter < 10000) {
      candidate = join(directory, `${base} (${counter}).txt`);
      counter += 1;
    }
    const options = {
      title: 'Save extracted text',
      defaultPath: candidate,
      filters: [{ name: 'Text file', extensions: ['txt'] }]
    };
    const owner = parent && !parent.isDestroyed() ? parent : BrowserWindow.getFocusedWindow();
    const result = owner
      ? await dialog.showSaveDialog(owner, options)
      : await dialog.showSaveDialog(options);
    if (result.canceled || !result.filePath) return { canceled: true };
    writeFileSync(result.filePath, request.text, 'utf8');
    rememberRevealPath(result.filePath);
    log.info('Extracted text saved', {
      path: result.filePath,
      characters: request.text.length
    });
    return { canceled: false, path: result.filePath };
  }

  async openLanguageSettings(): Promise<boolean> {
    if (process.platform !== 'win32') return false;
    try {
      await shell.openExternal('ms-settings:regionlanguage');
      return true;
    } catch (error) {
      log.warn('Could not open Windows language settings', { error: errorMessage(error) });
      return false;
    }
  }

  private async windowsScript(
    action: 'languages' | 'recognize',
    language?: string,
    image?: Buffer
  ): Promise<OcrScriptPayload> {
    const directory = mkdtempSync(join(tmpdir(), 'snapleaf-ocr-'));
    const resultPath = join(directory, 'result.json');
    const imagePath = join(directory, 'capture.png');
    try {
      if (image) writeFileSync(imagePath, image);
      const scriptPath = windowsOcrScriptPath();
      if (!existsSync(scriptPath)) throw new Error('The Windows OCR helper script is missing');
      await runProcess(
        'powershell.exe',
        ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'RemoteSigned', '-File', scriptPath],
        45_000,
        {
          SNAPLEAF_OCR_ACTION: action,
          SNAPLEAF_OCR_OUT: resultPath,
          SNAPLEAF_OCR_IMAGE: image ? imagePath : '',
          SNAPLEAF_OCR_LANGUAGE: language ?? ''
        }
      );
      if (!existsSync(resultPath)) throw new Error('Windows OCR did not return a result');
      if (readFileSync(resultPath).byteLength > 8 * 1024 * 1024) {
        throw new Error('Windows OCR returned an unexpectedly large result');
      }
      const raw = readFileSync(resultPath, 'utf8').replace(/^\uFEFF/, '');
      return JSON.parse(raw) as OcrScriptPayload;
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }

  private async tesseractLanguages(): Promise<OcrLanguageReport> {
    try {
      const { stdout } = await runProcess('tesseract', ['--list-langs'], 10_000);
      const languages = stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(
          (line) =>
            Boolean(line) &&
            !/^List of available languages/i.test(line) &&
            line !== 'osd'
        )
        .map((tag) => ({ tag, name: TESSERACT_LANGUAGE_NAMES[tag] ?? tag }));
      return {
        platform: process.platform,
        supported: languages.length > 0,
        languages,
        defaultTag: languages.find((language) => language.tag === 'eng')?.tag ?? languages[0]?.tag ?? null,
        note: languages.length
          ? 'Uses the Tesseract language data installed on this computer. Nothing is uploaded.'
          : 'Tesseract is installed but has no language data. Install at least one language pack.'
      };
    } catch (error) {
      log.warn('Tesseract OCR is unavailable', { error: errorMessage(error) });
      return {
        platform: process.platform,
        supported: false,
        languages: [],
        defaultTag: null,
        note: 'Text extraction on this platform uses a local Tesseract install. Install Tesseract and its language data, then restart Snapleaf. Everything stays on this computer.'
      };
    }
  }

  private async tesseractRecognize(
    image: Buffer,
    requestedLanguage?: string
  ): Promise<OcrRecognizeResult> {
    const report = await this.tesseractLanguages();
    if (!report.supported) throw new Error(report.note ?? 'Tesseract OCR is unavailable');
    const requested = validateLanguage(requestedLanguage);
    const language = requested || report.defaultTag || 'eng';
    if (!LANGUAGE_TAG_PATTERN.test(language)) throw new Error('Invalid OCR language');
    const directory = mkdtempSync(join(tmpdir(), 'snapleaf-ocr-'));
    const imagePath = join(directory, 'capture.png');
    try {
      writeFileSync(imagePath, image);
      const { stdout } = await runProcess(
        'tesseract',
        [
          imagePath,
          'stdout',
          '-l',
          language,
          '--oem',
          '1',
          '--psm',
          '3',
          '-c',
          'preserve_interword_spaces=1'
        ],
        60_000
      );
      const text = normalizeText(stdout);
      return {
        text,
        lines: text ? text.split('\n') : [],
        language,
        languageName: report.languages.find((item) => item.tag === language)?.name ?? language
      };
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }
}
