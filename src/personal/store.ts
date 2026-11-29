import { randomBytes } from 'crypto';
import { promises as fs } from 'fs';
import * as path from 'path';
import { Frame, Trace } from './ink';
import { roundTo } from './math';
import { ModelJson, parseModel } from './model';
import type { LabeledInk, PracticeInk } from './train';

/** 2 added `useLines`; version 1 files are read as having none. */
export const SAMPLES_VERSION = 2;
export const SAMPLES_FILE = 'samples.json';
export const MODEL_FILE = 'model.json';

const MAX_STROKES = 200;
const MAX_POINTS = 4000;
const MAX_TEXT = 200;
export const MAX_USE_TEXT = 60;
export const DEFAULT_MAX_USE_LINES = 3000;

export interface StoredSample {
  id: string;
  char: string;
  strokes: Trace[];
  /** The guide lines the sample was written against. */
  guide: Frame;
  /** Milliseconds since the epoch. */
  created: number;
}

export interface StoredPractice {
  id: string;
  text: string;
  strokes: Trace[];
  created: number;
}

/**
 * Who settled the text of a line learned from use: `machine` when the user
 * accepted the engine's top guess unchanged (Turbo or the first candidate),
 * `user` when they edited it or picked another candidate.
 */
export type UseLabel = 'machine' | 'user';

/** A drawing inserted during normal writing, with the text that was finally accepted for it. */
export interface StoredUseLine {
  id: string;
  text: string;
  strokes: Trace[];
  /** Size of the drawing area, in px. */
  width: number;
  height: number;
  /** The engine that recognized it. */
  engine: string;
  label: UseLabel;
  source: 'use';
  created: number;
}

export interface SampleFile {
  version: number;
  samples: StoredSample[];
  practice: StoredPractice[];
  useLines: StoredUseLine[];
}

export function emptySampleFile(): SampleFile {
  return { version: SAMPLES_VERSION, samples: [], practice: [], useLines: [] };
}

export function newId(): string {
  return randomBytes(8).toString('hex');
}

function finite(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function parseStrokes(value: unknown): Trace[] | undefined {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_STROKES) {
    return undefined;
  }
  const out: Trace[] = [];
  for (const item of value) {
    const s = item as Partial<Trace> | null;
    if (!s || !Array.isArray(s.x) || !Array.isArray(s.y) || s.x.length === 0 || s.x.length !== s.y.length || s.x.length > MAX_POINTS) {
      return undefined;
    }
    if (!s.x.every(finite) || !s.y.every(finite)) {
      return undefined;
    }
    out.push({ x: s.x.slice(), y: s.y.slice() });
  }
  return out;
}

/** Rounds coordinates to 0.1 px; finer detail is pointer noise and doubles the file size. */
export function compactStrokes(strokes: readonly Trace[]): Trace[] {
  return strokes.map((t) => ({ x: t.x.map((v) => roundTo(v, 1)), y: t.y.map((v) => roundTo(v, 1)) }));
}

/**
 * Validates a samples file read from disk or imported. Entries that are
 * malformed are dropped; a file from a newer version is refused so it is
 * never overwritten with less than it holds.
 */
export function parseSampleFile(value: unknown): SampleFile {
  const v = value as Partial<SampleFile> | null;
  if (!v || typeof v !== 'object' || !finite(v.version)) {
    throw new Error('This is not a Scrawl handwriting samples file.');
  }
  if (v.version > SAMPLES_VERSION) {
    throw new Error(`The samples file has version ${v.version}; this version of Scrawl reads up to ${SAMPLES_VERSION}. Update Scrawl.`);
  }
  const file = emptySampleFile();
  for (const item of Array.isArray(v.samples) ? v.samples : []) {
    const s = item as Partial<StoredSample> | null;
    const strokes = parseStrokes(s?.strokes);
    if (!s || !strokes || typeof s.char !== 'string' || [...s.char].length !== 1 || !s.guide) continue;
    if (!finite(s.guide.baseline) || !finite(s.guide.xHeight) || s.guide.xHeight <= 0) continue;
    file.samples.push({
      id: typeof s.id === 'string' && s.id ? s.id : newId(),
      char: s.char,
      strokes,
      guide: { baseline: s.guide.baseline, xHeight: s.guide.xHeight },
      created: finite(s.created) ? s.created : 0,
    });
  }
  for (const item of Array.isArray(v.practice) ? v.practice : []) {
    const p = item as Partial<StoredPractice> | null;
    const strokes = parseStrokes(p?.strokes);
    if (!p || !strokes || typeof p.text !== 'string' || !p.text.trim() || p.text.length > MAX_TEXT) continue;
    file.practice.push({
      id: typeof p.id === 'string' && p.id ? p.id : newId(),
      text: p.text,
      strokes,
      created: finite(p.created) ? p.created : 0,
    });
  }
  for (const item of Array.isArray(v.useLines) ? v.useLines : []) {
    const u = item as Partial<StoredUseLine> | null;
    const strokes = parseStrokes(u?.strokes);
    if (!u || !strokes || typeof u.text !== 'string' || !u.text.trim() || u.text.length > MAX_USE_TEXT) continue;
    file.useLines.push({
      id: typeof u.id === 'string' && u.id ? u.id : newId(),
      text: u.text,
      strokes,
      width: finite(u.width) && u.width > 0 ? u.width : 0,
      height: finite(u.height) && u.height > 0 ? u.height : 0,
      engine: typeof u.engine === 'string' ? u.engine.slice(0, 20) : '',
      label: u.label === 'user' ? 'user' : 'machine',
      source: 'use',
      created: finite(u.created) ? u.created : 0,
    });
  }
  return file;
}

/** Clamps `scrawl.personal.maxUseSamples` to 0..20000, falling back on non-finite values. */
export function clampMaxUseLines(value: unknown): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? value : DEFAULT_MAX_USE_LINES;
  return Math.min(20000, Math.max(0, Math.round(n)));
}

/** Keeps the `max` most recent lines learned from use. */
export function capUseLines(lines: readonly StoredUseLine[], max: number): StoredUseLine[] {
  const limit = Number.isFinite(max) ? Math.max(0, Math.floor(max)) : DEFAULT_MAX_USE_LINES;
  if (lines.length <= limit) {
    return [...lines];
  }
  return [...lines].sort((a, b) => a.created - b.created).slice(lines.length - limit);
}

/** Adds the entries of `incoming` that `base` does not have yet. */
export function mergeSampleFiles(base: SampleFile, incoming: SampleFile): SampleFile {
  const ids = new Set([...base.samples.map((s) => s.id), ...base.practice.map((p) => p.id), ...base.useLines.map((u) => u.id)]);
  return {
    version: SAMPLES_VERSION,
    samples: [...base.samples, ...incoming.samples.filter((s) => !ids.has(s.id))],
    practice: [...base.practice, ...incoming.practice.filter((p) => !ids.has(p.id))],
    useLines: [...base.useLines, ...incoming.useLines.filter((u) => !ids.has(u.id))],
  };
}

/** Training weight of a line learned from use: an untouched machine guess may be wrong, so it counts less. */
export function useLineWeight(label: UseLabel): number {
  return label === 'user' ? 1 : 0.5;
}

export function toTrainingData(file: SampleFile): { samples: LabeledInk[]; practice: PracticeInk[] } {
  return {
    samples: file.samples.map((s) => ({ char: s.char, strokes: s.strokes, frame: s.guide })),
    practice: [
      ...file.practice.map((p) => ({ text: p.text, strokes: p.strokes })),
      // Newest first, so caps during training keep the most recent writing.
      ...[...file.useLines]
        .sort((a, b) => b.created - a.created)
        .map((u) => ({ text: u.text, strokes: u.strokes, fromUse: true, weight: useLineWeight(u.label) })),
    ],
  };
}

/** Writes through a temporary file so a crash never leaves half a file behind. */
export async function writeFileAtomic(file: string, content: string): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(tmp, content, 'utf8');
  await fs.rename(tmp, file);
}

export async function readSampleFile(dir: string): Promise<SampleFile> {
  let text: string;
  try {
    text = await fs.readFile(path.join(dir, SAMPLES_FILE), 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return emptySampleFile();
    }
    throw err;
  }
  return parseSampleFile(JSON.parse(text));
}

export async function writeSampleFile(dir: string, file: SampleFile): Promise<void> {
  await writeFileAtomic(path.join(dir, SAMPLES_FILE), JSON.stringify(file));
}

export async function readModelFile(dir: string): Promise<ModelJson | undefined> {
  try {
    return parseModel(JSON.parse(await fs.readFile(path.join(dir, MODEL_FILE), 'utf8')));
  } catch {
    return undefined;
  }
}

export async function writeModelFile(dir: string, model: ModelJson): Promise<void> {
  await writeFileAtomic(path.join(dir, MODEL_FILE), JSON.stringify(model));
}

export async function deleteModelFile(dir: string): Promise<void> {
  await fs.rm(path.join(dir, MODEL_FILE), { force: true });
}
