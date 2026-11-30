import { message as msg } from '../shared/i18n.mjs';
import { DevicePreferences } from './device-preferences.mjs';
import { waitForRetry } from './retry.mjs';
import { shortcutStateSchema } from '../shared/screenshot-shortcut.mjs';

export class DeviceController {
  editors = new Map();
  listeners = new Set();
  state = { status: msg('status.connecting'), devices: [], recognitionLanguages: [], translationReady: false };
  constructor(api, { retryDelayMs = 1000, locale } = {}) {
    this.api = api; this.locale = locale; this.localeCleanups = [];
    this.retryDelayMs = retryDelayMs; this.clientId = crypto.randomUUID(); this.lifetime = new AbortController();
    if (locale) {
      const sync = () => { void locale.sync(api).catch(() => {}); };
      this.localeCleanups.push(locale.subscribe(sync));
      if (locale.form) this.localeCleanups.push(locale.form.subscribe(sync));
      sync();
    }
  }
  subscribe = listener => { this.listeners.add(listener); return () => this.listeners.delete(listener); };
  snapshot = () => this.state;
  preferences(device) {
    if (!this.editors.has(device.sn)) this.editors.set(device.sn, new DevicePreferences(this.api, device, (message, kind) => this.notice(message, kind)));
    return this.editors.get(device.sn);
  }
  publish(patch) { this.state = { ...this.state, ...patch }; for (const listener of this.listeners) listener(); }
  notice(message, kind = 'error') { this.publish({ toast: { id: crypto.randomUUID(), message, kind } }); }
  dismissToast(id) { if (this.state.toast?.id === id) this.publish({ toast: undefined }); }
  async refreshScreenshotShortcut() {
    if (this.lifetime.signal.aborted || typeof this.api.screenshotShortcut !== 'function' || this.shortcutLease || this.shortcutSaving) return undefined;
    const epoch = this.permissionEpoch ?? 0, revision = this.shortcutRevision ?? 0;
    if (this.shortcutRead?.epoch === epoch && this.shortcutRead.revision === revision) return this.shortcutRead.promise;
    const request = { epoch, revision };
    this.shortcutRead = request;
    request.promise = Promise.resolve().then(async () => {
      try {
        const result = await this.api.screenshotShortcut();
        if (this.lifetime.signal.aborted || epoch !== (this.permissionEpoch ?? 0) || revision !== (this.shortcutRevision ?? 0)) return undefined;
        const value = this.shortcutResult(result);
        this.publish({ screenshotShortcut: value, screenshotShortcutError: value.error });
        return value;
      } catch (error) {
        if (!this.lifetime.signal.aborted && epoch === (this.permissionEpoch ?? 0) && revision === (this.shortcutRevision ?? 0))
          this.publish({ screenshotShortcutError: error.message || msg('shortcut.unavailable') });
        return undefined;
      } finally { if (this.shortcutRead === request) this.shortcutRead = undefined; }
    });
    return request.promise;
  }
  shortcutResult(result) {
    if (!result?.ok) throw new Error(result?.error?.message || msg('shortcut.unavailable'));
    const parsed = shortcutStateSchema.safeParse(result.value);
    if (!parsed.success) throw new Error(msg('shortcut.unavailable'));
    return parsed.data;
  }
  async setScreenshotShortcut(binding) {
    if (this.lifetime.signal.aborted || this.shortcutSaving || typeof this.api.setScreenshotShortcut !== 'function') return false;
    this.shortcutSaving = true; this.shortcutRevision = (this.shortcutRevision ?? 0) + 1;
    const epoch = this.permissionEpoch ?? 0;
    this.publish({ screenshotShortcutBusy: true, screenshotShortcutError: '' });
    try {
      const value = this.shortcutResult(await this.api.setScreenshotShortcut(binding));
      if (this.lifetime.signal.aborted || epoch !== (this.permissionEpoch ?? 0)) return false;
      if (value.error) throw new Error(value.error);
      this.publish({ screenshotShortcut: value, screenshotShortcutError: '' }); return true;
    } catch (error) {
      if (!this.lifetime.signal.aborted && epoch === (this.permissionEpoch ?? 0)) this.publish({ screenshotShortcutError: error.message || msg('shortcut.saveFailed') });
      return false;
    } finally { this.shortcutSaving = false; if (!this.lifetime.signal.aborted) this.publish({ screenshotShortcutBusy: false }); }
  }
  async beginShortcutRecording() {
    if (this.lifetime.signal.aborted || this.shortcutLease || this.shortcutOpening || this.shortcutSaving) return false;
    if (this.shortcutEnding) await this.shortcutEnding;
    if (this.lifetime.signal.aborted || this.shortcutLease || this.shortcutOpening || this.shortcutSaving) return false;
    this.shortcutOpening = true;
    const lease = { id: crypto.randomUUID(), epoch: this.permissionEpoch ?? 0, renewing: false };
    this.shortcutRevision = (this.shortcutRevision ?? 0) + 1;
    this.shortcutLease = lease;
    this.publish({ screenshotShortcutOpening: true, screenshotShortcutError: '' });
    try {
      if (typeof this.api.pauseScreenshotShortcut !== 'function') throw new Error(msg('shortcut.unavailable'));
      const value = this.shortcutResult(await this.api.pauseScreenshotShortcut(lease.id, true));
      if (!value.supported || value.error) throw new Error(value.error || msg('shortcut.unavailable'));
      if (this.lifetime.signal.aborted || this.shortcutLease !== lease || lease.epoch !== (this.permissionEpoch ?? 0)) {
        void this.api.pauseScreenshotShortcut(lease.id, false).catch(() => {}); return false;
      }
      lease.guard = this.shortcutInputGuard;
      if (lease.guard) { lease.guardReady = Promise.resolve().then(() => lease.guard(true)); await lease.guardReady; }
      if (this.lifetime.signal.aborted || this.shortcutLease !== lease || lease.epoch !== (this.permissionEpoch ?? 0)) {
        void this.releaseShortcutInput(lease);
        void this.api.pauseScreenshotShortcut(lease.id, false).catch(() => {}); return false;
      }
      this.publish({ screenshotShortcutRecording: true });
      lease.timer = setInterval(() => { void this.renewShortcutRecording(lease); }, 10000);
      return true;
    } catch (error) {
      void this.releaseShortcutInput(lease);
      void Promise.resolve().then(() => this.api.pauseScreenshotShortcut?.(lease.id, false)).catch(() => {});
      if (this.shortcutLease === lease) this.shortcutLease = undefined;
      if (!this.lifetime.signal.aborted) this.publish({ screenshotShortcutError: error.message || msg('shortcut.unavailable'), screenshotShortcutRecording: false });
      return false;
    } finally {
      this.shortcutOpening = false;
      if (!this.lifetime.signal.aborted) this.publish({ screenshotShortcutOpening: false });
    }
  }
  async releaseShortcutInput(lease) {
    if (!lease.guard) return;
    await lease.guardReady?.catch(() => {});
    try { await lease.guard(false); } catch { /* Native input guard may already be disposed. */ }
  }
  async renewShortcutRecording(lease) {
    if (this.shortcutLease !== lease || lease.renewing || this.lifetime.signal.aborted) return;
    lease.renewing = true;
    try {
      const value = this.shortcutResult(await this.api.pauseScreenshotShortcut(lease.id, true));
      if (!value.supported || value.error) throw new Error(value.error || msg('shortcut.unavailable'));
    } catch (error) {
      if (this.shortcutLease === lease && !this.lifetime.signal.aborted) {
        this.publish({ screenshotShortcutError: error.message || msg('shortcut.unavailable') });
        await this.endShortcutRecording();
      }
    } finally { lease.renewing = false; }
  }
  endShortcutRecording() {
    if (this.shortcutEnding) return this.shortcutEnding;
    const lease = this.shortcutLease;
    if (!lease) return Promise.resolve();
    this.shortcutLease = undefined; clearInterval(lease.timer);
    if (!this.lifetime.signal.aborted) this.publish({ screenshotShortcutRecording: false });
    const ending = Promise.all([this.releaseShortcutInput(lease), Promise.resolve().then(() => this.api.pauseScreenshotShortcut?.(lease.id, false))]).then(([, result]) => {
      if (!this.lifetime.signal.aborted && !this.shortcutLease && lease.epoch === (this.permissionEpoch ?? 0) && result) {
        const value = this.shortcutResult(result); this.publish({ screenshotShortcut: value });
      }
    }).catch(error => {
      if (!this.lifetime.signal.aborted) this.publish({ screenshotShortcutError: error.message || msg('shortcut.unavailable') });
    }).finally(() => { if (this.shortcutEnding === ending) this.shortcutEnding = undefined; });
    this.shortcutEnding = ending; return ending;
  }
  async resetDeviceAndShortcut(device) {
    if (this.resetting || this.state.screenshotShortcutBusy || this.shortcutLease) return false;
    this.resetting = true;
    try {
      // 先清除全局快捷键；失败时不把其他设置伪报为一并恢复。
      if (typeof this.api.setScreenshotShortcut === 'function' && !await this.setScreenshotShortcut(null)) return false;
      if (device?.type === 'smart-mouse' && device.identityConfirmed && device.preferences) await this.preferences(device).reset();
      return true;
    } finally { this.resetting = false; }
  }
  refreshScreenshotPermissions(action = 'check', options) { return this.refreshPermissionStatus('screenshot', action, options); }
  refreshTypingPermissions(action = 'check', options) { return this.refreshPermissionStatus('typing', action, options); }
  async refreshPermissionStatus(kind, action, { automatic = false } = {}) {
    const method = `${kind}Permissions`, requestKey = `${kind}PermissionRequest`;
    const busyKey = `${kind}PermissionBusy`, errorKey = `${kind}PermissionError`, messageKey = `${kind}PermissionMessage`;
    const isTyping = kind === 'typing';
    const helper = isTyping ? 'Sonicloud Voice' : 'screenhelper';
    const fallback = msg('error.permission');
    if (this.lifetime.signal.aborted || typeof this.api[method] !== 'function') return undefined;
    const epoch = this.permissionEpoch ?? 0;
    if (this[requestKey]?.epoch === epoch) return this[requestKey].promise;
    this.publish({ [busyKey]: true, [errorKey]: undefined });
    const current = { epoch };
    current.promise = Promise.resolve().then(async () => {
      try {
        const result = await this.api[method](action);
        if (this.lifetime.signal.aborted || (this.permissionEpoch ?? 0) !== epoch) return undefined;
        const permissions = result?.value;
        const fields = isTyping ? ['supported', 'accessibility'] : ['supported', 'screenRecording', 'accessibility'];
        if (!result?.ok || !permissions || fields.some(key => typeof permissions[key] !== 'boolean')
          || typeof permissions.helperApp !== 'string') throw new Error(result?.error?.message || fallback);
        let message;
        const missing = !permissions.accessibility || (!isTyping && !permissions.screenRecording);
        if (action === 'screen' || action === 'accessibility') message = msg('permission.requested', { helper });
        else if (action === 'refresh' && permissions.supported && (isTyping ? !permissions.accessibility : !permissions.screenRecording)) message = msg('permission.pending');
        this.publish({ [method]: permissions, [messageKey]: message });
        if (automatic && permissions.supported && missing && !this.permissionPrompted) {
          this.permissionPrompted = true;
          this.notice(msg('permission.firstUse'), 'info');
        }
        return permissions;
      } catch (error) {
        if (!this.lifetime.signal.aborted && (this.permissionEpoch ?? 0) === epoch) {
          this.publish({ [method]: undefined, [errorKey]: error?.message || fallback });
          if (!automatic) this.notice(error?.message || fallback);
        }
        return undefined;
      } finally {
        if (this[requestKey] === current) this[requestKey] = undefined;
        if (!this.lifetime.signal.aborted && (this.permissionEpoch ?? 0) === epoch) this.publish({ [busyKey]: false });
      }
    });
    this[requestKey] = current;
    return current.promise;
  }
  async captureScreenshot() {
    if (this.lifetime.signal.aborted || this.state.screenshotBusy) return false;
    if (this.state.screenshotPermissionError || (this.state.screenshotPermissions?.supported && !this.state.screenshotPermissions.screenRecording)) {
      this.notice(this.state.screenshotPermissionError || msg('error.screenPermission')); return false;
    }
    this.publish({ screenshotBusy: true });
    try {
      const result = await this.api.captureScreenshot();
      if (!result.ok || !result.value) throw new Error(result.error?.message || msg('error.screenshot'));
      return true;
    } catch (error) {
      if (!this.lifetime.signal.aborted) this.notice(error.message || msg('error.screenshot'));
      return false;
    } finally {
      if (!this.lifetime.signal.aborted) this.publish({ screenshotBusy: false });
    }
  }
  connect() { return this.connecting ??= this.watchLoop(); }
  async watchLoop() {
    const signal = this.lifetime.signal;
    while (!signal.aborted) {
      this.permissionEpoch = (this.permissionEpoch ?? 0) + 1;
      this.permissionPrompted = false;
      void this.refreshScreenshotPermissions('check', { automatic: true });
      void this.refreshTypingPermissions('check', { automatic: true });
      void this.refreshScreenshotShortcut();
      try {
        this.stream = this.api.watch(this.clientId, signal);
        for await (const event of this.stream) {
          if (signal.aborted) return;
          await this.event(event);
        }
      } catch { /* Host reloads and transient transport failures are retried below. */ }
      finally { this.stream?.dispose?.(); this.stream = undefined; }
      if (signal.aborted) return;
      this.permissionEpoch++;
      void this.endShortcutRecording();
      this.publish({ status: msg('status.reconnecting'), devices: [],
        ...(typeof this.api.screenshotPermissions === 'function' ? { screenshotPermissions: undefined,
          screenshotPermissionBusy: false, screenshotPermissionError: msg('status.reconnecting') } : {}),
        ...(typeof this.api.typingPermissions === 'function' ? { typingPermissions: undefined,
          typingPermissionBusy: false, typingPermissionError: msg('status.reconnecting') } : {}) });
      await waitForRetry(signal, this.retryDelayMs);
    }
  }
  async event(event) {
    if (event.type === 'devices') {
      void this.locale?.sync(this.api).catch(() => {});
      void this.refreshScreenshotShortcut();
      const { type, ...state } = event;
      for (const device of event.devices) this.editors.get(device.sn)?.sync(device);
      this.publish(state); return;
    }
    if (event.type === 'screenshotShortcut') {
      const parsed = shortcutStateSchema.safeParse(event.value);
      if (parsed.success && !this.lifetime.signal.aborted) {
        this.shortcutRevision = (this.shortcutRevision ?? 0) + 1;
        this.publish({ screenshotShortcut: parsed.data, screenshotShortcutError: parsed.data.error });
      }
      return;
    }
    if (event.type === 'notice') this.notice(event.message);
  }
  dispose() {
    void this.endShortcutRecording();
    for (const dispose of this.localeCleanups) dispose();
    this.lifetime.abort(); this.stream?.dispose?.(); this.listeners.clear();
    for (const editor of this.editors.values()) editor.dispose();
    this.editors.clear();
  }
}
