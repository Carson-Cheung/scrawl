import { spawn, type ChildProcess } from 'node:child_process';
import * as path from 'node:path';
import { RecognitionError, type RecognitionRequest, type Recognizer } from './types';

const FIRST_REQUEST_TIMEOUT_MS = 15_000;
const REQUEST_TIMEOUT_MS = 8_000;
const STDERR_LIMIT = 4_000;

const NOT_WINDOWS_MESSAGE =
  'The Windows recognizer only works on Windows. Switch scrawl.engine to google.';
const NO_RECOGNIZERS_MESSAGE =
  'No Windows handwriting recognizer is installed. Open Settings > Time & language > ' +
  'Language & region > (your language) > Language options and install Handwriting, ' +
  'then try again. Or switch scrawl.engine to google.';

interface Pending {
  resolve(candidates: string[]): void;
  reject(err: unknown): void;
}

interface HelperMessage {
  ready?: boolean;
  recognizers?: unknown;
  id?: unknown;
  candidates?: unknown;
  error?: unknown;
}

class Helper {
  readonly ready: Promise<string[]>;
  private readonly pending = new Map<number, Pending>();
  private buffer = '';
  private stderr = '';
  private exited = false;
  private resolveReady!: (names: string[]) => void;
  private rejectReady!: (err: unknown) => void;

  constructor(
    private readonly proc: ChildProcess,
    private readonly onExit: (helper: Helper) => void,
  ) {
    this.ready = new Promise<string[]>((resolve, reject) => {
      this.resolveReady = resolve;
      this.rejectReady = reject;
    });
    // Startup failures are reported through the requests waiting on it.
    this.ready.catch(() => undefined);

    proc.stdout?.setEncoding('utf8');
    proc.stdout?.on('data', (chunk: string) => this.onStdout(chunk));
    proc.stderr?.setEncoding('utf8');
    proc.stderr?.on('data', (chunk: string) => {
      this.stderr = (this.stderr + chunk).slice(-STDERR_LIMIT);
    });
    // Writes after the helper died surface through 'exit', not as unhandled errors.
    proc.stdin?.on('error', () => undefined);
    proc.on('error', (err) => this.fail(new RecognitionError(this.describe(`Could not start the Windows handwriting helper: ${err.message}`), err)));
    proc.on('exit', (code, sig) => {
      const how = sig ? `signal ${sig}` : `exit code ${code ?? 'unknown'}`;
      this.fail(new RecognitionError(this.describe(`The Windows handwriting helper stopped unexpectedly (${how}).`)));
    });
  }

  send(id: number, payload: string, entry: Pending): void {
    if (this.exited || !this.proc.stdin) {
      entry.reject(new RecognitionError(this.describe('The Windows handwriting helper is not running.')));
      return;
    }
    this.pending.set(id, entry);
    this.proc.stdin.write(payload + '\n', 'utf8');
  }

  forget(id: number): void {
    this.pending.delete(id);
  }

  kill(reason: RecognitionError): void {
    this.fail(reason);
    if (this.proc.exitCode === null && this.proc.signalCode === null) {
      this.proc.kill();
    }
  }

  private describe(message: string): string {
    // PowerShell prints its banner when -File fails; it carries no useful detail.
    const lines = this.stderr
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !/^Windows PowerShell\b|^Copyright \(C\) Microsoft/i.test(l));
    return lines.length ? `${message} ${lines.slice(-5).join(' ')}` : message;
  }

  private fail(err: RecognitionError): void {
    if (this.exited) return;
    this.exited = true;
    this.rejectReady(err);
    const waiting = [...this.pending.values()];
    this.pending.clear();
    for (const entry of waiting) {
      entry.reject(err);
    }
    this.onExit(this);
  }

  private onStdout(chunk: string): void {
    this.buffer += chunk;
    let newline: number;
    while ((newline = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, newline).trim();
      this.buffer = this.buffer.slice(newline + 1);
      if (line) this.onLine(line);
    }
  }

  private onLine(line: string): void {
    let msg: HelperMessage;
    try {
      msg = JSON.parse(line) as HelperMessage;
    } catch {
      // PowerShell occasionally prints non-protocol text; keep it for error messages.
      this.stderr = (this.stderr + line + '\n').slice(-STDERR_LIMIT);
      return;
    }
    if (typeof msg !== 'object' || msg === null) return;

    if (typeof msg.ready === 'boolean') {
      if (!msg.ready) {
        const why = typeof msg.error === 'string' ? msg.error : 'unknown error';
        this.kill(new RecognitionError(`Windows handwriting recognition is unavailable: ${why}`));
        return;
      }
      const names = Array.isArray(msg.recognizers)
        ? msg.recognizers.filter((n): n is string => typeof n === 'string')
        : [];
      if (names.length === 0) {
        // Exit so the next request checks again after the user installs a recognizer.
        this.kill(new RecognitionError(NO_RECOGNIZERS_MESSAGE));
        return;
      }
      this.resolveReady(names);
      return;
    }

    if (typeof msg.id !== 'number') return;
    const entry = this.pending.get(msg.id);
    if (!entry) return;
    this.pending.delete(msg.id);
    if (typeof msg.error === 'string') {
      const text = /no handwriting recognizers/i.test(msg.error) ? NO_RECOGNIZERS_MESSAGE : `Windows handwriting recognition failed: ${msg.error}`;
      entry.reject(new RecognitionError(text));
    } else if (Array.isArray(msg.candidates)) {
      entry.resolve(msg.candidates.filter((c): c is string => typeof c === 'string' && c.length > 0));
    } else {
      entry.reject(new RecognitionError('The Windows handwriting helper sent an invalid response.'));
    }
  }
}

function abortReason(signal: AbortSignal): unknown {
  if (signal.reason !== undefined) return signal.reason;
  const err = new Error('The recognition request was aborted.');
  err.name = 'AbortError';
  return err;
}

function round(n: number): number {
  return Math.round(n * 10) / 10;
}

export function createWindowsRecognizer(ctx: { extensionPath: string }): Recognizer {
  const scriptPath = path.join(ctx.extensionPath, 'scripts', 'recognize-windows.ps1');
  let helper: Helper | undefined;
  let requestsSinceStart = 0;
  let nextId = 1;
  let disposed = false;

  function getHelper(): Helper {
    if (helper) return helper;
    const proc = spawn(
      'powershell.exe',
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath],
      { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] },
    );
    requestsSinceStart = 0;
    helper = new Helper(proc, (h) => {
      if (helper === h) helper = undefined;
    });
    return helper;
  }

  async function recognize(request: RecognitionRequest, signal?: AbortSignal): Promise<string[]> {
    if (process.platform !== 'win32') {
      throw new RecognitionError(NOT_WINDOWS_MESSAGE);
    }
    if (disposed) {
      throw new RecognitionError('The Windows recognizer has been disposed.');
    }
    if (signal?.aborted) throw abortReason(signal);

    const strokes = request.strokes
      .filter((s) => s.x.length > 0 && s.y.length > 0)
      .map((s) => ({ x: s.x.map(round), y: s.y.map(round) }));
    if (strokes.length === 0) return [];

    const h = getHelper();
    const id = nextId++;
    const timeoutMs = requestsSinceStart++ === 0 ? FIRST_REQUEST_TIMEOUT_MS : REQUEST_TIMEOUT_MS;
    // Timestamps are not used by the WinRT recognizer, so they are left out to keep lines short.
    const payload = JSON.stringify({
      id,
      strokes,
      width: request.width,
      height: request.height,
      language: request.language || 'en',
    });

    return new Promise<string[]>((resolve, reject) => {
      let settled = false;
      let timer: NodeJS.Timeout | undefined;

      const onAbort = (): void => {
        if (settled) return;
        h.forget(id);
        finish();
        reject(abortReason(signal!));
      };
      const finish = (): void => {
        settled = true;
        if (timer) clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
      };
      const entry: Pending = {
        resolve: (c) => {
          if (settled) return;
          finish();
          resolve(c);
        },
        reject: (e) => {
          if (settled) return;
          finish();
          reject(e);
        },
      };

      timer = setTimeout(() => {
        if (settled) return;
        const err = new RecognitionError(
          `Windows handwriting recognition timed out after ${timeoutMs / 1000} seconds.`,
        );
        entry.reject(err);
        // A stuck helper would also stall every later request, so start fresh next time.
        h.kill(new RecognitionError('The Windows handwriting helper was restarted after a timeout.'));
      }, timeoutMs);
      signal?.addEventListener('abort', onAbort, { once: true });

      h.ready.then(
        () => {
          if (!settled) h.send(id, payload, entry);
        },
        (err: unknown) => entry.reject(err),
      );
    });
  }

  return {
    id: 'windows',
    recognize,
    dispose(): void {
      disposed = true;
      const h = helper;
      helper = undefined;
      h?.kill(new RecognitionError('The Windows recognizer has been disposed.'));
    },
  };
}
