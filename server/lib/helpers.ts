import { spawn } from 'node:child_process';
import { AsyncLocalStorage } from 'node:async_hooks';

/** One finished external command, as the syscall log records it. */
export interface CmdLogEntry {
  cmd: string;
  duration: number;
  startTime: number;
  ok: boolean;
  pwd: string;
  reason: string | null;
  error?: string;
}

export interface RunCmdOptions {
  stdin?: string;
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  reason?: string;
  timeout?: number;
}

export const CMD_TIMEOUT = 60000;

type CmdLogSink = (entry: CmdLogEntry) => void;
const cmdLogStorage = new AsyncLocalStorage<{ onLog: CmdLogSink }>();

export function runWithCmdLog<T>(onLog: CmdLogSink, fn: () => T): T {
  return cmdLogStorage.run({ onLog }, fn);
}

export function runCmd(
  bin: string,
  args: string[],
  { stdin, env: cmdEnv, cwd, reason, timeout = CMD_TIMEOUT }: RunCmdOptions = {},
): Promise<string> {
  const cmd = `${bin} ${args.join(' ')}`;
  console.log(`runCmd > ${cmd}`);
  const startTime = Date.now();
  return new Promise<string>((resolve, reject) => {
    const child = spawn(bin, args, { cwd, env: cmdEnv, stdio: [stdin ? 'pipe' : 'ignore', 'pipe', 'pipe'] });
    const timer = setTimeout(() => { child.kill('SIGTERM'); setTimeout(() => { child.kill('SIGKILL'); }, 2000); }, timeout);
    if (stdin) { child.stdin?.write(stdin); child.stdin?.end(); }
    let stdout = '', stderr = '';
    child.stdout?.on('data', (chunk: Buffer) => { stdout += chunk; });
    child.stderr?.on('data', (chunk: Buffer) => { stderr += chunk; });
    child.on('close', (code) => {
      clearTimeout(timer);
      const duration = Date.now() - startTime;
      const entry: CmdLogEntry = { cmd, duration, startTime, ok: code === 0, pwd: cwd || process.cwd(), reason: reason || null };
      if (code !== 0) entry.error = stderr || `Exit code ${code}`;
      cmdLogStorage.getStore()?.onLog?.(entry);
      if (code === 0) resolve(stdout.trim());
      else reject(new Error(code === null ? `Command timed out after ${timeout / 1000}s: ${cmd}` : `Command failed: ${cmd}\n${stderr || `Exit code ${code}`}`));
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      const entry: CmdLogEntry = { cmd, duration: Date.now() - startTime, startTime, ok: false, pwd: cwd || process.cwd(), reason: reason || null, error: err.message };
      cmdLogStorage.getStore()?.onLog?.(entry);
      reject(new Error(`Command failed: ${cmd}\n${err.message}`));
    });
  });
}

export async function gh(args: string[], { reason }: { reason?: string } = {}): Promise<string> {
  // Under twin-servers `gh` is proxied to a host that caps concurrency, so a
  // call can sit in the queue before running — give it the same longer budget
  // claude gets there. Local runs hit gh directly and keep the 60s default.
  const timeout = process.env.TWIN_SERVERS === 'true' ? 180000 : CMD_TIMEOUT;
  return runCmd('gh', args, { reason, timeout });
}

export function escapeHtml(str: string): string {
  return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function daysSince(dateStr: string): number {
  return Math.floor((Date.now() - new Date(dateStr).getTime()) / 86_400_000);
}

export function daysClass(days: number): 'good' | 'warning' | 'bad' {
  if (days <= 3) return 'good';
  if (days <= 14) return 'warning';
  return 'bad';
}

// Defaults to now. Pass a time to state when DATA was fetched rather than when
// the page was rendered — after prefetching those are not the same moment.
export function todayStr(at = Date.now()) {
  const now = new Date(at);
  const offset = now.getTimezoneOffset();
  now.setMinutes(now.getMinutes() - offset);
  return now.toISOString().slice(0, 16).replace('T', ' ');
}
