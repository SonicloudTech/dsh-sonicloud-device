import { EventEmitter } from 'node:events';
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { normalizeShortcut, shortcutBindingSchema } from '../shared/screenshot-shortcut.mjs';
import { message as msg, safeMessage } from '../shared/i18n.mjs';

const KEY = 'dsh-asr/screenshot-shortcuts';
const storedSchema = z.object({ version: z.literal(1), platforms: z.object({
  win32: shortcutBindingSchema.nullable().optional(), darwin: shortcutBindingSchema.nullable().optional(),
}).strict() }).strict();
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const errorText = (error, fallback = 'shortcut.unavailable') => safeMessage(error?.message, fallback);
function payload(record) {
  if (!record) return { version: 1, platforms: {} };
  if (record.kind !== 'grant') throw new Error(msg('shortcut.saveFailed'));
  const parsed = storedSchema.safeParse(record.payload);
  if (!parsed.success) throw new Error(msg('shortcut.saveFailed'));
  return parsed.data;
}

export class ScreenshotShortcutService extends EventEmitter {
  constructor({ credentials, platform = process.platform, arch = process.arch, launch = fork,
    startTimeoutMs = 5000, timeoutMs = 3000, closeTimeoutMs = 750, retryDelayMs = 1000,
    leaseMs = 30000, now = () => Date.now() } = {}) {
    super();
    Object.assign(this, { credentials, platform: ['win32', 'darwin'].includes(platform) ? platform : 'other',
      arch, launch, startTimeoutMs, timeoutMs, closeTimeoutMs, retryDelayMs, leaseMs, now });
    this.supported = platform === 'win32' && arch === 'x64' || platform === 'darwin' && arch === 'arm64';
    this.binding = null; this.registered = false; this.error = ''; this.loaded = false;
    this.pending = new Map(); this.leases = new Map(); this.sequence = 0; this.generation = 0;
    this.activeGeneration = 0; this.operations = Promise.resolve(); this.closed = false; this.updating = false;
  }
  snapshot() {
    return { supported: this.supported, platform: this.platform, binding: structuredClone(this.binding),
      registered: this.registered, error: this.error };
  }
  changed() { if (!this.closed) this.emit('change', this.snapshot()); }
  assertOpen() { if (this.closed) throw new Error(msg('error.closed')); }
  enqueue(operation) {
    if (this.closed) return Promise.reject(new Error(msg('error.closed')));
    const pending = this.operations.then(() => { this.assertOpen(); return operation(); });
    this.operations = pending.catch(() => {});
    return pending;
  }
  async load() {
    if (this.loaded || !this.supported) return;
    let state;
    try { state = payload(await this.credentials.readRecord(KEY)); }
    catch { throw new Error(msg('shortcut.saveFailed')); }
    this.assertOpen();
    this.binding = normalizeShortcut(state.platforms[this.platform] ?? null, this.platform);
    this.loaded = true;
    if (!this.binding && this.error) { this.error = ''; this.changed(); }
  }
  async restore() {
    if (!this.supported) return;
    if (!this.binding) { this.registered = false; this.error = ''; return; }
    if (this.leases.size || this.registered) return;
    this.updating = true;
    try {
      this.activeGeneration = await this.applyNative(this.binding);
      this.registered = true; this.error = ''; this.changed();
    } finally { this.updating = false; }
  }
  start() {
    return this.enqueue(async () => {
      try { await this.load(); await this.restore(); }
      catch (error) {
        this.assertOpen(); this.error = errorText(error); this.registered = false; this.changed();
      }
      return this.snapshot();
    });
  }
  state() { return this.start(); }
  set(input) {
    return this.enqueue(async () => {
      if (!this.supported) throw new Error(msg('shortcut.unavailable'));
      const candidate = normalizeShortcut(input, this.platform);
      try { await this.load(); }
      catch (error) { this.error = errorText(error, 'shortcut.saveFailed'); this.changed(); throw new Error(this.error); }
      if (same(candidate, this.binding) && (candidate === null || this.registered)) {
        this.error = ''; this.changed(); return this.snapshot();
      }
      const previous = this.binding;
      let nativeChanged = false;
      this.updating = true;
      try {
        let generation = await this.applyNative(candidate); nativeChanged = true;
        if (this.leases.size && candidate) generation = await this.applyNative(null);
        this.assertOpen();
        try {
          await this.credentials.modifyRecord(KEY, record => {
            this.assertOpen();
            const state = payload(record);
            state.platforms[this.platform] = candidate;
            return { kind: 'grant', payload: state };
          });
        } catch { throw new Error(msg('shortcut.saveFailed')); }
        this.assertOpen();
        this.binding = candidate; this.activeGeneration = generation;
        this.registered = Boolean(candidate) && !this.leases.size;
        this.error = ''; this.changed(); return this.snapshot();
      } catch (error) {
        this.assertOpen();
        let rollbackFailed = false;
        if (nativeChanged) {
          try {
            this.activeGeneration = await this.applyNative(this.leases.size ? null : previous);
            this.registered = Boolean(previous) && !this.leases.size;
          } catch {
            rollbackFailed = true; this.registered = false;
            this.stopCurrentWorker(); this.emit('notice', msg('shortcut.unavailable'));
          }
        }
        this.error = rollbackFailed ? msg('shortcut.unavailable') : errorText(error);
        this.changed(); throw new Error(this.error);
      } finally { this.updating = false; }
    });
  }
  suspend(clientId, paused) {
    return this.enqueue(async () => {
      if (typeof clientId !== 'string' || !clientId.trim() || clientId.length > 80 || typeof paused !== 'boolean')
        throw new Error(msg('shortcut.invalid'));
      await this.load();
      if (!this.supported) return this.snapshot();
      if (paused) {
        this.leases.set(clientId, this.now() + this.leaseMs);
        this.scheduleExpiry();
        this.error = '';
        if (this.registered) {
          this.updating = true;
          try { this.activeGeneration = await this.applyNative(null); this.registered = false; this.error = ''; }
          catch (error) {
            this.leases.delete(clientId); this.scheduleExpiry(); this.error = errorText(error); this.changed(); throw new Error(this.error);
          } finally { this.updating = false; }
        }
      } else {
        this.leases.delete(clientId); this.scheduleExpiry();
        try { await this.restore(); }
        catch (error) { this.error = errorText(error); this.registered = false; }
      }
      this.changed(); return this.snapshot();
    });
  }
  scheduleExpiry() {
    clearTimeout(this.leaseTimer);
    if (this.closed || !this.leases.size) return;
    const earliest = Math.min(...this.leases.values());
    this.leaseTimer = setTimeout(() => {
      this.enqueue(async () => {
        for (const [client, deadline] of this.leases) if (deadline <= this.now()) this.leases.delete(client);
        this.scheduleExpiry();
        try { await this.restore(); }
        catch (error) { this.error = errorText(error); this.registered = false; this.emit('notice', this.error); }
        this.changed();
      }).catch(() => {});
    }, Math.max(1, earliest - this.now()));
    this.leaseTimer.unref?.();
  }
  async applyNative(binding) {
    this.assertOpen();
    const generation = ++this.generation;
    if (!binding && !this.child) return generation;
    await this.startWorker(); this.assertOpen();
    await this.command({ command: 'set', binding, generation });
    return generation;
  }
  startWorker() {
    this.assertOpen();
    if (this.starting) return this.starting.promise;
    if (this.child) return Promise.resolve();
    let child;
    try { child = this.launch(fileURLToPath(new URL('./screenshot-shortcut-worker.mjs', import.meta.url)), [],
      { stdio: ['ignore', 'ignore', 'ignore', 'ipc'], execArgv: [], windowsHide: true }); }
    catch { return Promise.reject(new Error(msg('shortcut.unavailable'))); }
    this.child = child;
    const starting = { child };
    starting.promise = new Promise((resolve, reject) => {
      starting.reject = reject;
      const timer = setTimeout(() => { this.workerFailed(child); child.kill(); }, this.startTimeoutMs);
      starting.clear = () => clearTimeout(timer);
      child.on('message', message => {
        if (this.child !== child || this.closed || !message || typeof message !== 'object') return;
        if (message.type === 'ready') {
          clearTimeout(timer); if (this.starting === starting) this.starting = undefined; resolve();
        } else if (message.type === 'trigger') {
          if (!this.updating && this.registered && !this.leases.size && message.generation === this.activeGeneration) this.emit('trigger');
        } else if (message.type === 'reply') {
          const pending = this.pending.get(message.requestId);
          if (!pending || pending.child !== child) return;
          clearTimeout(pending.timer); this.pending.delete(message.requestId);
          if (message.ok === true) pending.resolve(); else pending.reject(new Error(errorText({ message: message.message })));
        } else if (message.type === 'fatal') { this.workerFailed(child); child.kill(); }
      });
      child.once('error', () => this.workerFailed(child));
      child.once('exit', () => this.workerFailed(child));
      child.once('disconnect', () => this.workerFailed(child));
    });
    this.starting = starting;
    return starting.promise;
  }
  command(message) {
    const child = this.child;
    if (!child?.connected) return Promise.reject(new Error(msg('shortcut.unavailable')));
    const requestId = ++this.sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.workerFailed(child); child.kill(); }, this.timeoutMs);
      this.pending.set(requestId, { child, timer, resolve, reject });
      try {
        child.send({ ...message, requestId }, error => { if (error) { this.workerFailed(child); child.kill(); } });
      } catch { this.workerFailed(child); child.kill(); }
    });
  }
  workerFailed(child) {
    if (this.child !== child) return;
    this.child = undefined; this.registered = false; this.activeGeneration = 0;
    if (this.starting?.child === child) {
      this.starting.clear(); this.starting.reject(new Error(msg('shortcut.unavailable'))); this.starting = undefined;
    }
    for (const [id, pending] of this.pending) {
      if (pending.child !== child) continue;
      clearTimeout(pending.timer); this.pending.delete(id); pending.reject(new Error(msg('shortcut.unavailable')));
    }
    if (this.closed) return;
    this.error = msg('shortcut.unavailable'); this.changed();
    if (this.binding) this.emit('notice', this.error);
    if (this.binding && !this.retryTimer) {
      this.retryTimer = setTimeout(() => {
        this.retryTimer = undefined;
        this.enqueue(async () => {
          try { await this.restore(); }
          catch (error) { this.error = errorText(error); this.changed(); }
        }).catch(() => {});
      }, this.retryDelayMs);
      this.retryTimer.unref?.();
    }
  }
  stopCurrentWorker() {
    const child = this.child;
    if (!child) return;
    this.child = undefined; this.registered = false; this.activeGeneration = 0;
    child.kill();
  }
  close() {
    if (this.closing) return this.closing;
    this.closed = true; this.registered = false; this.activeGeneration = 0;
    clearTimeout(this.leaseTimer); clearTimeout(this.retryTimer); this.leases.clear();
    const child = this.child; this.child = undefined;
    if (this.starting) {
      this.starting.clear(); this.starting.reject(new Error(msg('error.closed'))); this.starting = undefined;
    }
    for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(new Error(msg('error.closed'))); }
    this.pending.clear();
    const stopped = !child ? Promise.resolve() : new Promise(resolve => {
      let timer;
      const done = () => { clearTimeout(timer); child.off('exit', done); resolve(); };
      timer = setTimeout(() => { child.kill(); done(); }, this.closeTimeoutMs);
      child.once('exit', done);
      try { if (child.connected) child.send({ command: 'close' }, error => { if (error) { child.kill(); done(); } }); else { child.kill(); done(); } }
      catch { child.kill(); done(); }
    });
    this.closing = Promise.allSettled([stopped, this.operations]).then(() => {});
    return this.closing;
  }
}
