// SPDX-License-Identifier: AGPL-3.0-only
//
// Steps run after a complete Sync, such as a ticket label sweep. The data folder's after-sync.json names them;
// the Sync reader itself stays read-only. A failed step is shown as a warning and never fails the Sync.
//
//   { "steps": [{ "name": "Ticket labels", "command": ["node", "/path/ticket-labels.mjs", "sweep", ...],
//                 "timeoutMs": 600000 }] }
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';

export type AfterSyncStep = { name: string; command: string[]; timeoutMs?: number | undefined };
/** `summary` is a passing command's last output line, such as the sweep's count. */
export type AfterSyncResult = { ok: true; summary?: string } | { ok: false; reason: string };
const StepSchema = z.object({
  name: z.string().min(1).max(60),
  command: z.array(z.string().min(1)).min(1),
  timeoutMs: z.number().int().positive().optional(),
});
const FileSchema = z.object({ steps: z.array(StepSchema) });
/** Ten minutes: a first sweep labels a few hundred tickets, a second apart. */
export const AFTER_SYNC_TIMEOUT_MS: number = 10 * 60_000;

/** The steps in `data/after-sync.json`; none when it is missing, and `invalid` when it cannot be read. */
export function readAfterSync(data: string): { steps: AfterSyncStep[]; invalid?: true } {
  let text: string;
  try {
    text = readFileSync(join(data, 'after-sync.json'), 'utf8');
  } catch {
    return { steps: [] };
  }
  try {
    const parsed = FileSchema.safeParse(JSON.parse(text));
    return parsed.success ? { steps: parsed.data.steps } : { steps: [], invalid: true };
  } catch {
    return { steps: [], invalid: true };
  }
}

/**
 * Runs one step in the data folder. Never throws. A failure carries the command's last error line, else its last
 * output line; a pass keeps its last output line as the summary.
 */
/** The last non-blank line of a command's output, at most 180 characters. */
const lastLine = (text: string): string =>
  (text.trim().split('\n').pop() ?? '').trim().slice(0, 180);

export function runAfterSync(step: AfterSyncStep, data: string): Promise<AfterSyncResult> {
  return new Promise((resolve) => {
    const [command = '', ...args] = step.command;
    let err = '';
    let out = '';
    let expired = false;
    const child = spawn(command, args, {
      cwd: data,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stderr.on('data', (chunk: Buffer) => {
      err = (err + chunk.toString('utf8')).slice(-4_000);
    });
    child.stdout.on('data', (chunk: Buffer) => {
      out = (out + chunk.toString('utf8')).slice(-4_000);
    });
    const timer = setTimeout(() => {
      expired = true;
      try {
        if (child.pid) process.kill(-child.pid, 'SIGKILL');
      } catch {}
    }, step.timeoutMs ?? AFTER_SYNC_TIMEOUT_MS);
    child.once('error', (error) => {
      clearTimeout(timer);
      resolve({ ok: false, reason: error.message.slice(0, 180) });
    });
    child.once('close', (code) => {
      clearTimeout(timer);
      if (expired) resolve({ ok: false, reason: 'timed out' });
      else if (code === 0) {
        const summary = lastLine(out);
        resolve(summary ? { ok: true, summary } : { ok: true });
      } else
        resolve({
          ok: false,
          reason: lastLine(err) || lastLine(out) || `exit ${code ?? 'signal'}`,
        });
    });
  });
}
