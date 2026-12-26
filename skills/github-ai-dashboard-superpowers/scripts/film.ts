/**
 * Films a page for `report film`: Chrome opens one side's address, the steps are done in it, and what the window shows
 * becomes a WebM video. Nothing to install: it speaks to Chrome over its debugging port, and Chrome encodes the video.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const sleep = (ms: number): Promise<void> => new Promise((done) => { setTimeout(done, ms); });
/** How long a step waits for an element. */
const WAIT_MS = 10_000;
/** A picture at least this often, also while nothing moves: a player can only jump to a picture. */
const STILL_MS = 250;
/** How long one photograph of a still page may take. */
const SHOT_MS = 2000;
const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;
const KEY_MS = 1000;

type Json = Record<string, any>;
export type Steps = Record<string, (page: Page) => unknown>;
export interface Take { video: Buffer; begun: number; ended: number; marks: { step: string; at: number }[] }

/** A tab of Chrome, by its debugging address. */
class Tab {
  private id = 0;
  private readonly waiting = new Map<number, { done: (result: Json) => void; fail: (err: Error) => void }>();
  readonly on = new Map<string, (params: Json) => void>();
  private readonly socket: WebSocket;
  private constructor(socket: WebSocket) {
    this.socket = socket;
    socket.onmessage = ({ data }) => {
      const message = JSON.parse(String(data)) as Json;
      if (!message.id) { this.on.get(message.method)?.(message.params); return; }
      const asked = this.waiting.get(message.id)!;
      this.waiting.delete(message.id);
      if (message.error) asked.fail(new Error(message.error.message)); else asked.done(message.result);
    };
    socket.onclose = () => { for (const { fail } of this.waiting.values()) fail(new Error('Chrome closed the page')); };
  }

  static async open(address: string): Promise<Tab> {
    const socket = new WebSocket(address);
    await new Promise((done, fail) => { socket.onopen = done; socket.onerror = () => fail(new Error(`no answer from Chrome at ${address}`)); });
    return new Tab(socket);
  }

  send(method: string, params: Json = {}): Promise<Json> {
    return new Promise((done, fail) => { this.waiting.set(++this.id, { done, fail }); this.socket.send(JSON.stringify({ id: this.id, method, params })); });
  }

  /** `fn` run in the page with `args`; its result, or its error. */
  async call(fn: string, ...args: unknown[]): Promise<any> {
    const { result, exceptionDetails } = await this.send('Runtime.evaluate', { expression: `(${fn})(...${JSON.stringify(args)})`, awaitPromise: true, returnByValue: true, userGesture: true });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  }
}

/** Runs in the page: where the middle of the element is once it can be clicked, or why it cannot. `text=…` finds the innermost element with that text, a whole match first. */
const FIND = `(target) => {
  const shown = (el) => { const r = el.getBoundingClientRect(), s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden'; };
  const deep = (root, css) => [...root.querySelectorAll('*')].flatMap((el) => [...(el.matches(css) ? [el] : []), ...(el.shadowRoot ? deep(el.shadowRoot, css) : [])]);
  let found;
  if (target.startsWith('text=')) {
    const words = target.slice(5).trim(), said = (el) => (el.innerText ?? el.value ?? '').replace(/\\s+/g, ' ').trim();
    const all = deep(document, 'body *').filter((el) => !/^(SCRIPT|STYLE)$/.test(el.tagName) && shown(el) && said(el).includes(words));
    const inner = all.filter((el) => !all.some((other) => other !== el && el.contains(other)));
    found = inner.find((el) => said(el) === words) ?? inner[0];
  } else found = deep(document, target).find(shown);
  if (!found) return { why: 'nothing visible matches' };
  found.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  const r = found.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + r.height / 2;
  let top = document.elementFromPoint(x, y);
  while (top?.shadowRoot?.elementFromPoint(x, y) && top.shadowRoot.elementFromPoint(x, y) !== top) top = top.shadowRoot.elementFromPoint(x, y);
  const within = (el) => { for (; el; el = el.parentNode ?? el.host) if (el === found) return true; return false; };
  const label = top?.closest('label');
  if (!top || !(within(top) || found.contains(top) || (label && label.control === found))) return { why: 'it is covered by ' + (top ? '<' + top.tagName.toLowerCase() + (top.id ? ' id="' + top.id + '"' : '') + '>' : 'the edge of the window') };
  return { x, y };
}`;

/** Runs in every page: the pointer and the key last pressed, drawn above everything, dialogs too. */
const POINTER = `(() => {
  if (window !== top) return;
  const box = (css) => { const el = document.createElement('div'); el.popover = 'manual'; el.style.cssText = 'position:fixed;margin:0;border:0;padding:0;overflow:visible;pointer-events:none;inset:auto;' + css; return el; };
  const raise = (el) => { if (!el.isConnected) document.documentElement.append(el); if (el.matches(':popover-open')) el.hidePopover(); el.showPopover(); };
  const dot = box('width:18px;height:18px;border-radius:50%;background:#f0883ecc;border:2px solid #fff;transform:translate(-50%,-50%);'), keys = box('left:50%;bottom:60px;transform:translateX(-50%);padding:8px 22px;border-radius:10px;background:#f0883e;color:#fff;font:700 24px system-ui;');
  window.__film = {
    move(x, y, ms) { raise(dot); dot.style.transition = 'left ' + ms + 'ms, top ' + ms + 'ms'; dot.style.left = x + 'px'; dot.style.top = y + 'px'; },
    key(name) { keys.textContent = name; raise(keys); clearTimeout(window.__film.hide); window.__film.hide = setTimeout(() => keys.hidePopover(), 1000); },
  };
})()`;

const KEYS: Record<string, [code: string, number: number, text?: string]> = {
  Enter: ['Enter', 13, '\r'], Escape: ['Escape', 27], Tab: ['Tab', 9], Backspace: ['Backspace', 8], Delete: ['Delete', 46], Space: ['Space', 32, ' '],
  ArrowLeft: ['ArrowLeft', 37], ArrowUp: ['ArrowUp', 38], ArrowRight: ['ArrowRight', 39], ArrowDown: ['ArrowDown', 40], Home: ['Home', 36], End: ['End', 35], PageUp: ['PageUp', 33], PageDown: ['PageDown', 34],
};
const MODIFIERS: Record<string, number> = { Alt: 1, Control: 2, Meta: 4, Shift: 8 };

/** What a step does things with. */
export class Page {
  private readonly tab: Tab;
  private readonly url: string;
  /** Which side is filmed, counted from 1. */
  readonly side: number;
  constructor(tab: Tab, url: string, side: number) { this.tab = tab; this.url = url; this.side = side; }

  /** Open an address: a path of this side's, or a whole one. */
  async goto(path = ''): Promise<void> {
    const loaded = new Promise<void>((done) => { this.tab.on.set('Page.loadEventFired', () => done()); });
    const { errorText } = await this.tab.send('Page.navigate', { url: new URL(path, this.url).href });
    if (errorText) throw new Error(`${new URL(path, this.url).href}: ${errorText}`);
    // A page that streams may never finish loading.
    await Promise.race([loaded, sleep(WAIT_MS)]);
    await sleep(300);
  }
  async reload(): Promise<void> { await this.goto(await this.evaluate(() => location.href) as string); }

  /** Wait: so many milliseconds, or until the element shows. */
  async wait(what: number | string): Promise<void> { if (typeof what === 'number') await sleep(what); else await this.find(what); }

  async click(target: string): Promise<void> {
    await this.hover(target);
    // Found again: what moved the pointer there may have moved the element.
    const { x, y } = await this.find(target);
    await this.mouse('mousePressed', x, y);
    await this.mouse('mouseReleased', x, y);
  }
  async hover(target: string): Promise<void> { const { x, y } = await this.find(target); await this.move(x, y, 400); }
  /** Press on the element, move by so many pixels, let go. */
  async drag(target: string, dx: number, dy = 0): Promise<void> {
    const { x, y } = await this.find(target);
    await this.move(x, y, 400);
    await this.mouse('mousePressed', x, y);
    for (let i = 1; i <= 12; i++) { await this.move(x + dx * i / 12, y + dy * i / 12, 30, 1); }
    await this.mouse('mouseReleased', x + dx, y + dy);
  }
  /** Type into what has the focus. */
  async type(text: string): Promise<void> {
    for (const key of text) { await this.key(key === '\n' ? 'Enter' : key, 0); await sleep(45); }
  }
  /** Press a key: `Enter`, `Escape`, `a`, `Control+a`. */
  async press(keys: string): Promise<void> {
    const parts = keys.split(/\+(?=.)/), name = parts.pop()!;
    const unknown = parts.find((part) => !(part in MODIFIERS));
    if (unknown || ([...name].length > 1 && !(name in KEYS))) throw new Error(`no key "${unknown ?? name}": one character, ${Object.keys(KEYS).join(', ')}, with ${Object.keys(MODIFIERS).join('+, ')}+ before it`);
    await this.tab.call('(name) => window.__film.key(name)', keys);
    await sleep(300);
    await this.key(name, parts.reduce((sum, part) => sum + MODIFIERS[part]!, 0));
  }
  /** Run a function in the page and get what it returns. It sees nothing of the file it is written in: pass what it needs. */
  evaluate(fn: (...args: any[]) => unknown, ...args: unknown[]): Promise<unknown> { return this.tab.call(String(fn), ...args); }

  private async find(target: string): Promise<{ x: number; y: number }> {
    let last: Json = {}, before: Json = {};
    for (const until = Date.now() + WAIT_MS; Date.now() < until; await sleep(100)) {
      last = await this.tab.call(FIND, target) as Json;
      // Twice in one place: what slides in is not there yet.
      if (!last.why && last.x === before.x && last.y === before.y) return last as { x: number; y: number };
      before = last;
    }
    throw new Error(`"${target}": ${last.why ?? 'it never stands still'}, after ${WAIT_MS / 1000} s`);
  }
  private async move(x: number, y: number, ms: number, buttons = 0): Promise<void> {
    await this.tab.call('(x, y, ms) => window.__film.move(x, y, ms)', x, y, ms);
    await sleep(ms);
    await this.mouse('mouseMoved', x, y, buttons);
  }
  private async mouse(type: string, x: number, y: number, buttons = type === 'mousePressed' ? 1 : 0): Promise<void> {
    await this.tab.send('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' && !buttons ? 'none' : 'left', buttons, clickCount: type === 'mouseMoved' ? 0 : 1 });
  }
  private async key(name: string, modifiers: number): Promise<void> {
    const [code, number, own] = KEYS[name] ?? ['', name.toUpperCase().charCodeAt(0), name];
    // With Control or Meta held a letter is a command, not text.
    const text = modifiers & (MODIFIERS.Control! | MODIFIERS.Meta!) ? undefined : own;
    const key = { key: name === 'Space' ? ' ' : name, code: code || (/^[a-z]$/i.test(name) ? `Key${name.toUpperCase()}` : ''), windowsVirtualKeyCode: number, modifiers };
    await this.tab.send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', ...key, text });
    await this.tab.send('Input.dispatchKeyEvent', { type: 'keyUp', ...key });
  }
}

/** Runs in an empty page of the same Chrome: the pictures as VP8, each with its time and whether it stands alone. */
const ENCODER = `(width, height) => {
  const chunks = [], canvas = new OffscreenCanvas(width, height), ctx = canvas.getContext('2d');
  let failed = null;
  const encoder = new VideoEncoder({ error: (err) => { failed = err; }, output: (chunk) => {
    const bytes = new Uint8Array(chunk.byteLength); chunk.copyTo(bytes);
    chunks.push([chunk.timestamp / 1000, chunk.type === 'key', bytes.toBase64 ? bytes.toBase64() : btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(''))]);
  } });
  encoder.configure({ codec: 'vp8', width, height, bitrate: 4_000_000, latencyMode: 'quality' });
  let shown = null;
  window.add = async (frames) => { for (const [at, key, picture] of frames) {
    if (picture) shown = await createImageBitmap(await (await fetch('data:image/jpeg;base64,' + picture)).blob());
    ctx.drawImage(shown, 0, 0, width, height);
    const frame = new VideoFrame(canvas, { timestamp: at * 1000 });
    encoder.encode(frame, { keyFrame: key }); frame.close();
  } };
  window.finish = async () => { await encoder.flush(); if (failed) throw failed; return chunks; };
}`;

// ---- WebM: the few parts of Matroska a player needs to show a video and to jump in it.
const size = (n: number): Buffer => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(n) | (1n << 56n)); return b; };
const el = (id: number, ...body: Buffer[]): Buffer => {
  const hex = id.toString(16), data = Buffer.concat(body);
  return Buffer.concat([Buffer.from(hex.padStart(hex.length + hex.length % 2, '0'), 'hex'), size(data.length), data]);
};
const uint = (n: number): Buffer => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(n)); return b; };
const real = (n: number): Buffer => { const b = Buffer.alloc(8); b.writeDoubleBE(n); return b; };
const words = (s: string): Buffer => Buffer.from(s, 'utf8');

type Chunk = [at: number, key: boolean, bytes: string];
function webm(chunks: Chunk[], width: number, height: number, length: number): Buffer {
  const clusters: { at: number; body: Buffer }[] = [];
  for (let i = 0; i < chunks.length;) {
    const at = Math.round(chunks[i]![0]), blocks: Buffer[] = [];
    do {
      const [time, key, bytes] = chunks[i]!, head = Buffer.alloc(4);
      head[0] = 0x81; head.writeInt16BE(Math.round(time) - at, 1); head[3] = key ? 0x80 : 0;
      blocks.push(el(0xa3, head, Buffer.from(bytes, 'base64')));
      i++;
    } while (i < chunks.length && !chunks[i]![1]);
    clusters.push({ at, body: el(0x1f43b675, el(0xe7, uint(at)), ...blocks) });
  }
  const info = el(0x1549a966, el(0x2ad7b1, uint(1_000_000)), el(0x4489, real(length)), el(0x4d80, words('report film')), el(0x5741, words('report film')));
  const tracks = el(0x1654ae6b, el(0xae, el(0xd7, uint(1)), el(0x73c5, uint(1)), el(0x83, uint(1)), el(0x86, words('V_VP8')), el(0xe0, el(0xb0, uint(width)), el(0xba, uint(height)))));
  // Every number takes 8 bytes, so the index is as long whatever it says, and it can stand before what it points at.
  const index = (from: number): Buffer => {
    let place = from;
    return el(0x1c53bb6b, ...clusters.map(({ at, body }) => { const here = place; place += body.length; return el(0xbb, el(0xb3, uint(at)), el(0xb7, el(0xf7, uint(1)), el(0xf1, uint(here)))); }));
  };
  const before = info.length + tracks.length;
  const cues = index(before + index(0).length);
  return Buffer.concat([
    el(0x1a45dfa3, el(0x4282, words('webm')), el(0x4287, uint(4)), el(0x4285, uint(2))),
    el(0x18538067, info, tracks, cues, ...clusters.map(({ body }) => body)),
  ]);
}

/** Runs `run` with a Chrome of its own, started for it and stopped after it: its address, its first tab, its profile's folder. */
async function inChrome<T>(chrome: string, width: number, height: number, run: (base: string, tab: Tab, profile: string) => Promise<T>): Promise<T> {
  // A profile of its own: a Chrome the user has open must not take the page over.
  const profile = mkdtempSync(join(tmpdir(), 'report-film-'));
  const child = spawn(chrome, ['--headless=new', '--no-first-run', '--no-default-browser-check', '--hide-scrollbars', '--force-device-scale-factor=1', '--remote-debugging-port=0',
    `--user-data-dir=${profile}`, `--window-size=${Math.max(width, 600)},${height + 200}`, 'about:blank'], { stdio: 'ignore' });
  const gone = new Promise<void>((done) => { child.on('exit', () => done()); });
  // However this program ends, its Chrome ends too: one left behind kept a processor busy (2026-12-26).
  const stop = (): void => { child.kill(); }, quit = (): void => process.exit(1);
  process.on('exit', stop);
  for (const signal of SIGNALS) process.on(signal, quit);
  try {
    const port = join(profile, 'DevToolsActivePort');
    for (const until = Date.now() + 30_000; !existsSync(port) || !readFileSync(port, 'utf8').includes('\n');) {
      if (child.exitCode !== null || Date.now() > until) throw new Error(`Chrome did not start (${chrome})`);
      await sleep(50);
    }
    const base = `http://127.0.0.1:${readFileSync(port, 'utf8').split('\n')[0]}`;
    const first = (await (await fetch(`${base}/json`)).json() as Json[]).find((each) => each.type === 'page')!;
    const tab = await Tab.open(first.webSocketDebuggerUrl);
    await tab.send('Page.enable');
    await tab.send('Runtime.enable');
    return await run(base, tab, profile);
  } finally {
    process.off('exit', stop);
    for (const signal of SIGNALS) process.off(signal, quit);
    child.kill();
    await gone;
    rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
  }
}

/** The last picture of the video in `file`, as a PNG in `png`: the player stands on it at the end. */
export async function lastPicture(chrome: string, file: string, png: string): Promise<void> {
  const data = `data:video/${file.endsWith('.mp4') ? 'mp4' : 'webm'};base64,${readFileSync(file).toString('base64')}`;
  await inChrome(chrome, 800, 600, async (_base, tab) => {
    await tab.call('() => { window.parts = []; }');
    for (let at = 0; at < data.length; at += 4_000_000) await tab.call('(part) => { window.parts.push(part); }', data.slice(at, at + 4_000_000));
    // A recorded video may not say how long it is: past its end, Chrome stops at the last picture.
    const url = await tab.call(`() => new Promise((done, fail) => {
      const video = document.createElement('video');
      video.muted = true;
      video.onerror = () => fail(new Error('Chrome cannot play the video'));
      video.onloadeddata = () => {
        // Seeked, yet its picture may not be there to copy: a still came out empty (2026-12-26). Copied again until it is.
        const copy = () => {
          const c = document.createElement('canvas'); c.width = video.videoWidth; c.height = video.videoHeight;
          const pen = c.getContext('2d'); pen.drawImage(video, 0, 0);
          if (pen.getImageData(0, 0, 1, 1).data[3]) done(c.toDataURL()); else setTimeout(copy, 50);
        };
        video.onseeked = copy;
        video.currentTime = 1e6;
      };
      video.src = window.parts.join('');
    })`) as string;
    writeFileSync(png, Buffer.from(url.slice(url.indexOf(',') + 1), 'base64'));
  });
}

/** Films one side. A step that fails says which it was, and leaves a picture of what the page showed. */
export async function film({ chrome, url, side, steps, width, height, tail = 1500 }: { chrome: string; url: string; side: number; steps: Steps; width: number; height: number; tail?: number }): Promise<Take> {
  return inChrome(chrome, width, height, async (base, tab, profile) => {
  let filming = true;
  try {
    await tab.send('Page.addScriptToEvaluateOnNewDocument', { source: POINTER });
    await tab.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    // An alert or a confirm would stop the page for good: it is answered with yes.
    tab.on.set('Page.javascriptDialogOpening', () => { void tab.send('Page.handleJavaScriptDialog', { accept: true }); });
    const page = new Page(tab, url, side);
    await page.goto();
    const pictures: { at: number; data: string }[] = [];
    // One that arrives after a newer one is left out: a video's times only go up.
    const take = (at: number, data: string): void => { if (!pictures.length || at > pictures.at(-1)!.at) pictures.push({ at, data }); };
    tab.on.set('Page.screencastFrame', ({ data, sessionId, metadata }) => { take(metadata.timestamp * 1000, data); void tab.send('Page.screencastFrameAck', { sessionId }); });
    // Chrome leaves a picture out while the one before is on its way, and sends none after it when the page then stands still:
    // the last change was missing from a video. So a still page is photographed.
    const still = async (): Promise<void> => {
      for (; filming; await sleep(50)) {
        if (!pictures.length || Date.now() - pictures.at(-1)!.at < STILL_MS) continue;
        // A page on its way to another one gives no picture, or never answers: the next round takes it.
        const at = Date.now(), shot = tab.send('Page.captureScreenshot', { format: 'jpeg', quality: 90 }).catch((err: Error) => {
          if (!/Not attached to an active page/.test(err.message)) throw err;
        });
        const taken = await Promise.race([shot, sleep(SHOT_MS)]);
        if (taken) take(at, taken.data as string);
      }
    };
    await tab.send('Page.startScreencast', { format: 'jpeg', quality: 90, maxWidth: width, maxHeight: height });
    const marks: Take['marks'] = [];
    const act = async (): Promise<void> => {
      for (const until = Date.now() + WAIT_MS; !pictures.length;) { if (Date.now() > until) throw new Error('Chrome sent no picture of the page'); await sleep(20); }
      await sleep(500);
      for (const [step, run] of Object.entries(steps)) {
        marks.push({ step, at: Date.now() });
        try { await run(page); } catch (err) {
          const shot = join(tmpdir(), `report-film-side-${side}-${Date.now()}.png`);
          writeFileSync(shot, Buffer.from((await tab.send('Page.captureScreenshot')).data as string, 'base64'));
          throw new Error(`side ${side}, step ${marks.length} "${step}": ${(err as Error).message}. What the page showed: ${shot}`);
        }
        await sleep(900);
      }
      await sleep(tail);
      filming = false;
    };
    await Promise.all([act(), still()]);
    await tab.send('Page.stopScreencast');
    const begun = pictures[0]!.at, ended = Date.now();
    const empty = join(profile, 'empty.html');
    writeFileSync(empty, '<!doctype html><title>encoder</title>');
    const made = await (await fetch(`${base}/json/new?${pathToFileURL(empty).href}`, { method: 'PUT' })).json() as Json;
    const maker = await Tab.open(made.webSocketDebuggerUrl);
    for (const until = Date.now() + WAIT_MS; await maker.call('() => document.title') !== 'encoder';) { if (Date.now() > until) throw new Error('Chrome opened no page to make the video in'); await sleep(50); }
    await maker.call(ENCODER, width, height);
    // Each picture at its time, and again while nothing changed.
    const frames: [number, boolean, string | null][] = [];
    let last = -KEY_MS;
    const add = (at: number, picture: string | null): void => { const key = at - last >= KEY_MS || !frames.length; if (key) last = at; frames.push([at, key, picture]); };
    pictures.forEach(({ at, data }, i) => {
      const from = Math.round(at - begun), to = Math.round((pictures[i + 1]?.at ?? ended) - begun);
      // Two pictures in one millisecond: the later one counts.
      if (i + 1 < pictures.length && to <= from) return;
      add(from, data);
      for (let t = from + STILL_MS; t < to; t += STILL_MS) add(t, null);
    });
    for (let i = 0; i < frames.length; i += 40) await maker.call('(frames) => window.add(frames)', frames.slice(i, i + 40));
    return { video: webm(await maker.call('() => window.finish()') as Chunk[], width, height, ended - begun), begun, ended, marks };
  } finally { filming = false; }
  });
}
