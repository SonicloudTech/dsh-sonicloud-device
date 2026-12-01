import koffi from 'koffi';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeShortcut } from '../shared/screenshot-shortcut.mjs';
import { message as msg } from '../shared/i18n.mjs';

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const WIN_KEYS = { ArrowLeft: 0x25, ArrowUp: 0x26, ArrowRight: 0x27, ArrowDown: 0x28, Home: 0x24, End: 0x23,
  PageUp: 0x21, PageDown: 0x22, Insert: 0x2d, Delete: 0x2e, Backspace: 8, Space: 0x20, Tab: 9, Enter: 13, Escape: 27 };
const WIN_SCAN_CODES = { KeyA: 0x1e, KeyB: 0x30, KeyC: 0x2e, KeyD: 0x20, KeyE: 0x12, KeyF: 0x21,
  KeyG: 0x22, KeyH: 0x23, KeyI: 0x17, KeyJ: 0x24, KeyK: 0x25, KeyL: 0x26, KeyM: 0x32,
  KeyN: 0x31, KeyO: 0x18, KeyP: 0x19, KeyQ: 0x10, KeyR: 0x13, KeyS: 0x1f, KeyT: 0x14,
  KeyU: 0x16, KeyV: 0x2f, KeyW: 0x11, KeyX: 0x2d, KeyY: 0x15, KeyZ: 0x2c,
  Digit1: 0x02, Digit2: 0x03, Digit3: 0x04, Digit4: 0x05, Digit5: 0x06, Digit6: 0x07,
  Digit7: 0x08, Digit8: 0x09, Digit9: 0x0a, Digit0: 0x0b };
const MAC_KEYS = { KeyA: 0, KeyS: 1, KeyD: 2, KeyF: 3, KeyH: 4, KeyG: 5, KeyZ: 6, KeyX: 7, KeyC: 8,
  KeyV: 9, KeyB: 11, KeyQ: 12, KeyW: 13, KeyE: 14, KeyR: 15, KeyY: 16, KeyT: 17, Digit1: 18, Digit2: 19,
  Digit3: 20, Digit4: 21, Digit6: 22, Digit5: 23, Digit9: 25, Digit7: 26, Digit8: 28, Digit0: 29,
  KeyO: 31, KeyU: 32, KeyI: 34, KeyP: 35, Enter: 36, KeyL: 37, KeyJ: 38, KeyK: 40, KeyN: 45,
  KeyM: 46, Tab: 48, Space: 49, Backspace: 51, Escape: 53, F5: 96, F6: 97, F7: 98, F3: 99, F8: 100,
  F9: 101, F11: 103, F10: 109, Insert: 114, Home: 115, PageUp: 116, Delete: 117, F4: 118, End: 119,
  F2: 120, PageDown: 121, F1: 122, ArrowLeft: 123, ArrowRight: 124, ArrowDown: 125, ArrowUp: 126 };

function windowsApi() {
  const user = koffi.load('user32.dll'), kernel = koffi.load('kernel32.dll');
  const point = koffi.struct({ x: 'int32', y: 'int32' });
  const message = koffi.struct({ hwnd: 'void *', message: 'uint32', wParam: 'uintptr_t', lParam: 'intptr_t',
    time: 'uint32', pt: point, lPrivate: 'uint32' });
  const foreground = user.func('void *__stdcall GetForegroundWindow()');
  const thread = user.func('uint32 __stdcall GetWindowThreadProcessId(void *window, void *processId)');
  const layout = user.func('void *__stdcall GetKeyboardLayout(uint32 threadId)');
  const map = user.func('uint32 __stdcall MapVirtualKeyExW(uint32 code, uint32 mapType, void *layout)');
  return {
    register: user.func('int __stdcall RegisterHotKey(void *window, int id, uint32 modifiers, uint32 key)'),
    unregister: user.func('int __stdcall UnregisterHotKey(void *window, int id)'),
    peek: user.func('PeekMessageW', 'int', [koffi.out(koffi.pointer(message)), 'void *', 'uint32', 'uint32', 'uint32']),
    lastError: kernel.func('uint32 __stdcall GetLastError()'),
    physicalKey: scanCode => { const window = foreground(); return map(scanCode, 3, layout(window ? thread(window, null) : 0)); },
  };
}

export function createWindowsHotkeyAdapter({ onTrigger = () => {}, api = windowsApi() } = {}) {
  let current, nextId = 0x5300, closed = false;
  const drain = deliver => {
    for (let i = 0; i < 64; i++) {
      const event = {};
      if (!api.peek(event, null, 0x0312, 0x0312, 1)) break;
      if (deliver && current && Number(event.wParam) === current.id) onTrigger(current.generation);
    }
  };
  return {
    set(input, generation) {
      if (closed) throw new Error(msg('shortcut.unavailable'));
      const binding = normalizeShortcut(input, 'win32');
      if (current && same(current.binding, binding)) { current.generation = generation; drain(false); return; }
      let candidate;
      if (binding) {
        if (++nextId > 0xbfff) throw new Error(msg('shortcut.unavailable'));
        const flags = binding.modifiers.reduce((value, key) => value | { Alt: 1, Control: 2, Shift: 4 }[key], 0) | 0x4000;
        const key = WIN_SCAN_CODES[binding.code] && api.physicalKey ? api.physicalKey(WIN_SCAN_CODES[binding.code])
          : binding.code.startsWith('Key') ? binding.code.charCodeAt(3)
          : binding.code.startsWith('Digit') ? binding.code.charCodeAt(5)
            : /^F\d+$/.test(binding.code) ? 0x6f + Number(binding.code.slice(1)) : WIN_KEYS[binding.code];
        if (!key) throw new Error(msg('shortcut.invalid'));
        if (!api.register(null, nextId, flags, key))
          throw new Error(msg(api.lastError() === 1409 ? 'shortcut.conflict' : 'shortcut.unavailable'));
        candidate = { binding, generation, id: nextId };
      }
      if (current && !api.unregister(null, current.id)) {
        if (candidate) api.unregister(null, candidate.id);
        throw new Error(msg('shortcut.unavailable'));
      }
      current = candidate; drain(false);
    },
    poll() { if (!closed) drain(true); },
    close() { if (closed) return; closed = true; if (current) api.unregister(null, current.id); current = undefined; drain(false); },
  };
}

function suppressDockActivation() {
  // [NSApp setActivationPolicy:NSApplicationActivationPolicyProhibited]（=2）。
  // worker 与宿主是同一个 app bundle 二进制：Carbon 热键注册会让 LaunchServices
  // 把本进程登记为第二个可激活应用（Dock 出现双图标，并干扰宿主的激活状态，
  // 2026-11-30 实测宿主 renderer 被 kill）。本进程是纯后台热键监听者，注册前
  // 显式禁止激活。仅真 macApi 路径调用（测试注入 mock，不加载 dylib）。
  const objc = koffi.load('/usr/lib/libobjc.dylib');
  const getClass = objc.func('void *objc_getClass(const char *name)');
  const registerSel = objc.func('void *sel_registerName(const char *name)');
  const send0 = objc.func('void *objc_msgSend(void *self, void *sel)');
  const sendLong = objc.func('void *objc_msgSend(void *self, void *sel, long policy)');
  const app = send0(getClass('NSApplication'), registerSel('sharedApplication'));
  if (app) sendLong(app, registerSel('setActivationPolicy:'), 2);
}

function macApi() {
  suppressDockActivation();
  const carbon = koffi.load('/System/Library/Frameworks/Carbon.framework/Carbon');
  const hotkeyId = koffi.struct({ signature: 'uint32', id: 'uint32' });
  const eventType = koffi.struct({ eventClass: 'uint32', eventKind: 'uint32' });
  return {
    target: carbon.func('void *GetApplicationEventTarget()'),
    register: carbon.func('RegisterEventHotKey', 'int32', ['uint32', 'uint32', hotkeyId, 'void *', 'uint32', koffi.out(koffi.pointer('void *'))]),
    unregister: carbon.func('int32 UnregisterEventHotKey(void *hotkey)'),
    receive: carbon.func('ReceiveNextEvent', 'int32', ['uint32', koffi.pointer(eventType), 'double', 'uint8', koffi.out(koffi.pointer('void *'))]),
    kind: carbon.func('uint32 GetEventKind(void *event)'),
    parameter: carbon.func('GetEventParameter', 'int32', ['void *', 'uint32', 'uint32', 'void *', 'uintptr_t', 'void *', koffi.out(koffi.pointer(hotkeyId))]),
    release: carbon.func('void ReleaseEvent(void *event)'),
  };
}

export function createMacHotkeyAdapter({ onTrigger = () => {}, api = macApi() } = {}) {
  const signature = 0x53434c44, target = api.target();
  const types = [{ eventClass: 0x6b657962, eventKind: 5 }, { eventClass: 0x6b657962, eventKind: 6 }];
  let current, nextId = 0, held = false, closed = false;
  const drain = deliver => {
    for (let i = 0; i < 64; i++) {
      const output = [null];
      const rc = api.receive(types.length, types, 0, 1, output);
      if (rc === -9875) break;
      if (rc !== 0 || !output[0]) throw new Error(msg('shortcut.unavailable'));
      const event = output[0];
      try {
        const id = {}, kind = api.kind(event);
        if (!deliver || !current || api.parameter(event, 0x2d2d2d2d, 0x686b6964, null, 8, null, id) !== 0
          || id.signature !== signature || id.id !== current.id) continue;
        if (kind === 6) held = false;
        else if (kind === 5 && !held) { held = true; onTrigger(current.generation); }
      } finally { api.release(event); }
    }
  };
  return {
    set(input, generation) {
      if (closed) throw new Error(msg('shortcut.unavailable'));
      const binding = normalizeShortcut(input, 'darwin');
      if (current && same(current.binding, binding)) { current.generation = generation; held = false; drain(false); return; }
      let candidate;
      if (binding) {
        const id = ++nextId, ref = [null];
        const modifiers = binding.modifiers.reduce((value, key) => value | { Meta: 256, Shift: 512, Alt: 2048, Control: 4096 }[key], 0);
        // Carbon 默认允许共享热键；exclusive 才能在保存时发现其他进程占用。
        const rc = api.register(MAC_KEYS[binding.code], modifiers, { signature, id }, target, 1, ref);
        if (rc !== 0 || !ref[0]) throw new Error(msg(rc === -9878 ? 'shortcut.conflict' : 'shortcut.unavailable'));
        candidate = { binding, generation, id, ref: ref[0] };
      }
      if (current && api.unregister(current.ref) !== 0) {
        if (candidate) api.unregister(candidate.ref);
        throw new Error(msg('shortcut.unavailable'));
      }
      current = candidate; held = false; drain(false);
    },
    poll() { if (!closed) drain(true); },
    close() { if (closed) return; closed = true; if (current) api.unregister(current.ref); current = undefined; held = false; drain(false); },
  };
}

export function createNativeShortcutAdapter({ platform = process.platform, ...options } = {}) {
  if (platform === 'win32') return createWindowsHotkeyAdapter(options);
  if (platform === 'darwin') return createMacHotkeyAdapter(options);
  throw new Error(msg('shortcut.unavailable'));
}

function runWorker() {
  let adapter, timer, closed = false;
  const send = value => { if (process.connected) { try { process.send(value, () => {}); } catch {} } };
  const close = (code = 0) => {
    if (closed) return;
    closed = true; clearInterval(timer);
    try { adapter?.close(); } catch {}
    if (process.connected) process.disconnect();
    process.exitCode = code;
  };
  try {
    adapter = createNativeShortcutAdapter({ onTrigger: generation => send({ type: 'trigger', generation }) });
    timer = setInterval(() => { try { adapter.poll(); } catch { send({ type: 'fatal', message: msg('shortcut.unavailable') }); close(1); } }, 20);
    process.on('message', message => {
      if (closed || !message || typeof message !== 'object') return;
      if (message.command === 'close') { close(); return; }
      if (message.command !== 'set' || !Number.isSafeInteger(message.requestId) || !Number.isSafeInteger(message.generation)) return;
      try {
        adapter.set(message.binding, message.generation);
        send({ type: 'reply', requestId: message.requestId, ok: true });
      } catch (error) { send({ type: 'reply', requestId: message.requestId, ok: false, message: error.message }); }
    });
    process.once('disconnect', () => close());
    send({ type: 'ready' });
  } catch { send({ type: 'fatal', message: msg('shortcut.unavailable') }); close(1); }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url) && process.send) runWorker();
