import { app } from 'electron';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { normalizeVersion } from '../shared/update';

/** One version's section of CHANGELOG.md. */
export interface ChangelogEntry {
  version: string;
  date: string | null;
  notes: string;
}

/**
 * Where the changelog can be. The packaged app carries a copy in resources;
 * development and unpackaged builds read the repository file.
 */
function candidates(): string[] {
  const list = [join(process.resourcesPath, 'CHANGELOG.md'), join(app.getAppPath(), 'CHANGELOG.md')];
  // A packaged app must not read a changelog from whatever directory it was
  // launched in; keep the working-directory fallback for development only.
  if (!app.isPackaged) list.push(join(process.cwd(), 'CHANGELOG.md'));
  return list;
}

function readChangelog(): string {
  for (const file of candidates()) {
    try {
      if (existsSync(file)) return readFileSync(file, 'utf8');
    } catch {
      // Try the next location; a missing changelog only costs the fallback.
    }
  }
  return '';
}

/**
 * The section for `version`, or null when the changelog has no such heading.
 *
 * Headings follow Keep a Changelog: `## [5.0.0] - 2026-12-10`, with the date
 * optional. The body keeps its Markdown so the renderer can show Added /
 * Changed / Fixed as real sections.
 */
export function changelogEntry(version: string): ChangelogEntry | null {
  const wanted = normalizeVersion(version);
  if (!wanted) return null;

  const text = readChangelog();
  if (!text) return null;

  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const heading = /^##\s+\[?v?([0-9][0-9A-Za-z.+-]*)\]?(?:\s*[-–—]\s*(.+?))?\s*$/;
  let start = -1;
  let date: string | null = null;

  for (let index = 0; index < lines.length; index += 1) {
    const match = heading.exec(lines[index]);
    if (!match) continue;
    if (normalizeVersion(match[1]) !== wanted) continue;
    start = index + 1;
    date = match[2]?.trim() || null;
    break;
  }

  if (start < 0) return null;

  const body: string[] = [];
  for (let index = start; index < lines.length; index += 1) {
    if (/^##\s+/.test(lines[index]) || /^---\s*$/.test(lines[index])) break;
    body.push(lines[index]);
  }

  return {
    version: wanted,
    date,
    notes: body.join('\n').trim()
  };
}
