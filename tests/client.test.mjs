import { dictionaries, translate, message as msg } from '../src/shared/i18n.mjs';
import { hostLocale } from './locale-helper.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { DeviceStore } from '../src/devices/store.mjs';
import { defaultPreferences, languageKey } from '../src/shared/devices.mjs';
import { ServiceStore } from '../src/host/store.mjs';
import { AsyncItems, MemoryCredentials } from './helpers.mjs';

test('built client hides shared services, edits per-device preferences, and disposes UI', async () => {
  const dom = new JSDOM('<html><head></head><body><div id="root"></div></body></html>', { url: 'https://localhost/' });
  const original = { window: globalThis.window, document: globalThis.document, act: globalThis.IS_REACT_ACT_ENVIRONMENT };
  globalThis.window = dom.window; globalThis.document = dom.window.document; globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const registrations = new Map(); const cleanups = []; let remoteDisposed = false;
  const store = new ServiceStore(new MemoryCredentials());
  let catalogCalls = 0;
  const shortcutCalls = [], pauseCalls = [], inputGuards = [];
  let shortcutFailure = false;
  let shortcutState = { supported: true, platform: 'win32', binding: null, registered: false, error: '' };
  const permissionCalls = [];
  let screenshotPermissions = { supported: false, screenRecording: true, accessibility: true, helperApp: '' };
  const typingPermissionCalls = [];
  let typingPermissions = { supported: false, accessibility: true, helperApp: '' };
  const events = new AsyncItems();
  const deviceStore = new DeviceStore(new MemoryCredentials());
  let connectedDevices = [];
  const devicesEvent = () => ({ type: 'devices', status: '就绪', devices: connectedDevices, recognitionLanguages: [languageKey(defaultPreferences().recognition)], translationReady: false });
  const reportDpi = async (sn, dpi, level) => {
    const saved = await deviceStore.reportDpi(sn, dpi);
    connectedDevices = connectedDevices.map(device => device.sn === sn ? { ...device, ...saved, dpiRaw: level, dpiState: 'reported' } : device);
    events.push(devicesEvent());
  };
  const api = {
    syncLocale: async () => true,
    watch: () => events,
    screenshotShortcut: async () => ({ ok: true, value: structuredClone(shortcutState) }),
    setScreenshotShortcut: async binding => {
      shortcutCalls.push(binding);
      if (shortcutFailure) return { ok: false, error: { message: msg('shortcut.conflict') } };
      shortcutState = { ...shortcutState, binding, registered: Boolean(binding) };
      return { ok: true, value: structuredClone(shortcutState) };
    },
    pauseScreenshotShortcut: async (clientId, paused) => { pauseCalls.push({ clientId, paused }); return { ok: true, value: structuredClone(shortcutState) }; },
    screenshotPermissions: async action => { permissionCalls.push(action); return { ok: true, value: { ...screenshotPermissions } }; },
    typingPermissions: async action => { typingPermissionCalls.push(action); return { ok: true, value: { ...typingPermissions } }; },
    saveDevice: async (sn, revision, preferences) => {
      const saved = await deviceStore.save(sn, revision, preferences);
      connectedDevices = connectedDevices.map(device => device.sn === sn ? { ...device, ...saved } : device); events.push(devicesEvent());
      return { ok: true, value: { ...saved, message: '已保存' } };
    },
    cancel: async () => ({ ok: true, value: true }),
    catalog: async () => { catalogCalls++; return { ok: true, value: await store.catalog() }; },
  };
  const Button = ({ children, variant, size, icon, ...props }) => React.createElement('button', { type: 'button', ...props }, children);
  const Modal = ({ open, title, children, footer, onClose, closeLabel }) => open ? React.createElement('div', { role: 'dialog', 'aria-label': title, onKeyDown: event => { if (event.key === 'Escape') onClose(); } }, React.createElement('button', { 'aria-label': closeLabel, onClick: onClose }, closeLabel), children, footer) : null;
  const Menu = ({ open, anchor, items, onSelect }) => React.createElement(React.Fragment, null, anchor,
    open && React.createElement('div', { role: 'menu' }, items.map(item => React.createElement('button', {
      key: item.id, role: 'menuitem', disabled: item.disabled, 'data-value': item.id, onClick: () => onSelect(item.id),
    }, item.label))));
  const Switch = ({ checked, onChange, label }) => React.createElement('button', { role: 'switch', 'aria-label': label, 'aria-checked': checked, onClick: () => onChange(!checked) });
  let linkInputProps, shortcutInputProps;
  const Input = props => {
    if (props['aria-label'] === '一键链接 URL') linkInputProps = props;
    if (props.className === 'dsh-mouse-shortcut-input') shortcutInputProps = props;
    return React.createElement('input', props);
  };
  const IconChevronDownOutlineRegular = () => null;
  const Toast = ({ text, onDone }) => React.createElement('div', { role: 'alert', 'data-test-toast': true }, text, React.createElement('button', { onClick: onDone }, '关闭提示'));
  const IconWarningOutlineRegular = () => null;
  let entry;
  const sandbox = { window: { __ModuleLoader__: { load: value => { entry = value; } } }, document: dom.window.document,
    crypto: globalThis.crypto, URL, AbortController, setTimeout, clearTimeout, setInterval, clearInterval, console, MutationObserver: dom.window.MutationObserver };
  vm.runInNewContext(await readFile('dist/client.js', 'utf8'), sandbox);
  assert.equal(entry.id, '@sonicloud/dsh-sonicloud-device');
  const plugin = entry.factory(name => {
    if (name === 'react') return React;
    if (name === '@deepseek-ai/dsh-client-ui-primitives') return { Button, Modal, Menu, Switch, Input, IconChevronDownOutlineRegular, Toast, IconWarningOutlineRegular };
    throw new Error(`Unexpected browser dependency ${name}`);
  });
  const record = (options, component) => {
    const key = options.name + (options.key !== undefined ? ':' + options.key : '');
    registrations.set(key, { options, component });
    return () => registrations.delete(key);
  };
  const makeScope = () => {
    const scope = {
      remote: { asr: api },
      effect: factory => { cleanups.push(factory()); },
      slots: { inject: (name, fn) => fn(), register: record },
      inject: (services, callback) => {
        const teardowns = [];
        callback({
          slots: { inject: (name, fn) => { teardowns.push(fn()); }, register: record },
          shortcuts: services.includes('shortcuts') ? { recording: async active => { inputGuards.push(active); } } : undefined,
          effect: factory => { teardowns.push(factory()); },
        });
        return { dispose: () => { for (const teardown of teardowns.splice(0).reverse()) teardown?.(); } };
      },
    };
    return scope;
  };
  const scope = makeScope();
  const { host: locale, form } = hostLocale();
  const ctx = {
    locale, configForms: { get: () => form },
    effect: factory => { cleanups.push(factory()); },
    remote: { $mount: async remote => { assert.ok(remote.descriptors.some(item => item.method === 'setScreenshotShortcut')); return () => { remoteDisposed = true; }; } },
    inject: (services, callback) => { callback(scope); return { dispose: async () => { for (const cleanup of cleanups) await cleanup(); } }; },
  };
  const dispose = await plugin.apply(ctx);
  const settings = registrations.get('settings.section');
  assert.equal(settings.options.label(), '声云设备'); assert.equal(registrations.get('conversation.input.overlay').options.id, 'dsh-sonicloud-device-ai-target');
  const panelRow = registrations.get('sidebar.panellist');
  const mainPanel = registrations.get('main:dsh-sonicloud-device-panel');
  assert.equal(panelRow.options.id, 'dsh-sonicloud-device-panel');
  assert.equal(panelRow.options.label(), '声云设备');
  assert.equal(mainPanel.options.key, 'dsh-sonicloud-device-panel');
  assert.equal(mainPanel.component.displayName ?? mainPanel.component.name, 'DevicesPanel');
  assert.equal(dom.window.document.querySelector('.dsh-mouse-status'), null);
  const root = createRoot(dom.window.document.getElementById('root'));
  const overlay = registrations.get('shell.overlay');
  const overlayNode = dom.window.document.createElement('div'); dom.window.document.body.append(overlayNode);
  const overlayRoot = createRoot(overlayNode);
  try {
    await act(async () => overlayRoot.render(React.createElement(overlay.component, overlay.options.inject())));
    await act(async () => root.render(React.createElement(settings.component, { ...settings.options.inject() })));
    assert.match(dom.window.document.body.textContent, /暂无设备连接/);
    const screenshotButton = () => dom.window.document.querySelector('[aria-label="设置快捷键"]');
    assert.equal(dom.window.document.querySelector('[aria-label="开始截图"]'), null);
    await act(async () => screenshotButton().click());
    assert.equal(pauseCalls.at(-1).paused, true);
    assert.equal(inputGuards.at(-1), true);
    assert.ok(dom.window.document.querySelector('[role="dialog"][aria-label="设置截图快捷键"]'));
    const shortcutInput = () => dom.window.document.querySelector('[aria-label="按下组合键"]');
    await act(async () => shortcutInputProps.onKeyDown({ key: 's', code: 'KeyS', ctrlKey: true, shiftKey: true, preventDefault() {}, stopPropagation() {} }));
    assert.match(shortcutInput().value, /Ctrl.*Shift.*S/);
    for (const ignored of [{ key: 'a', code: 'KeyA', ctrlKey: true, repeat: true }, { key: 'a', code: 'KeyA', ctrlKey: true, isComposing: true }]) {
      await act(async () => shortcutInputProps.onKeyDown(ignored));
      assert.match(shortcutInput().value, /Ctrl.*Shift.*S/);
    }
    const dialogButton = label => [...dom.window.document.querySelectorAll('[role="dialog"] button')].find(button => button.textContent === label);
    shortcutFailure = true;
    await act(async () => dialogButton('保存').click());
    assert.ok(shortcutInput(), '保存冲突时保留录入弹窗');
    assert.match(shortcutInput().value, /Ctrl.*Shift.*S/);
    assert.equal(dom.window.document.querySelector('.dsh-mouse-shortcut-value').textContent, '未设置');
    shortcutFailure = false;
    await act(async () => dialogButton('保存').click());
    assert.equal(dom.window.document.querySelector('[role="dialog"]'), null);
    assert.equal(pauseCalls.at(-1).paused, false);
    assert.equal(inputGuards.at(-1), false);
    assert.deepEqual(JSON.parse(JSON.stringify(shortcutCalls.at(-1))), { code: 'KeyS', modifiers: ['Control', 'Shift'] });
    assert.match(dom.window.document.querySelector('.dsh-mouse-shortcut-value').textContent, /Ctrl.*Shift.*S/);
    await act(async () => screenshotButton().click());
    await act(async () => dialogButton('清除').click());
    assert.equal(shortcutCalls.at(-1), null);
    assert.equal(dom.window.document.querySelector('.dsh-mouse-shortcut-value').textContent, '未设置');
    const permissionController = settings.options.inject().controller;
    shortcutState.platform = 'darwin';
    await act(async () => permissionController.refreshScreenshotShortcut());
    await act(async () => screenshotButton().click());
    const suggested = [...dom.window.document.querySelectorAll('[role="dialog"] button')].find(button => /使用推荐组合/.test(button.textContent));
    assert.match(suggested.textContent, /⇧.*⌘.*S/);
    await act(async () => suggested.click());
    await act(async () => dialogButton('保存').click());
    assert.deepEqual(JSON.parse(JSON.stringify(shortcutCalls.at(-1))), { code: 'KeyS', modifiers: ['Shift', 'Meta'] });
    typingPermissions = { supported: true, accessibility: false, helperApp: '/cache/Sonicloud Voice.app' };
    await act(async () => permissionController.refreshTypingPermissions());
    assert.match(dom.window.document.querySelector('[aria-label="打字上屏权限"]').textContent, /Sonicloud Voice.*待授权/s);
    assert.equal(screenshotButton().disabled, false);
    const screenshotRow = screenshotButton().closest('.dsh-mouse-row'), reset = dom.window.document.querySelector('.dsh-mouse-reset'), permissionsSection = dom.window.document.querySelector('.dsh-mouse-permissions');
    assert.ok(screenshotRow.compareDocumentPosition(reset) & dom.window.Node.DOCUMENT_POSITION_FOLLOWING);
    assert.ok(reset.compareDocumentPosition(permissionsSection) & dom.window.Node.DOCUMENT_POSITION_FOLLOWING);
    await act(async () => dom.window.document.querySelector('[aria-label="授权打字辅助功能"]').click());
    assert.equal(typingPermissionCalls.at(-1), 'accessibility');
    assert.match(dom.window.document.querySelector('[aria-label="打字上屏权限"]').textContent, /仍可识别并复制文字/);
    typingPermissions.accessibility = true;
    await act(async () => dom.window.document.querySelector('[aria-label="重新检查"]').click());
    assert.equal(typingPermissionCalls.at(-1), 'refresh');
    assert.equal(dom.window.document.querySelector('[aria-label="授权打字辅助功能"]'), null);
    assert.equal(dom.window.document.querySelector('[aria-label="打字上屏权限"] .is-granted').textContent, '✓已授权');
    screenshotPermissions = { supported: true, screenRecording: false, accessibility: false, helperApp: '/cache/screenhelper.app' };
    await act(async () => permissionController.refreshScreenshotPermissions());
    assert.equal(screenshotButton().disabled, false, '未获截图权限仍可设置快捷键');
    assert.match(dom.window.document.querySelector('[aria-label="截图权限"]').textContent, /screenhelper.*待授权/s);
    await act(async () => dom.window.document.querySelector('[aria-label="授权屏幕录制"]').click());
    assert.equal(permissionCalls.at(-1), 'screen');
    assert.equal(dom.window.document.querySelectorAll('[aria-label="截图权限"] .is-granted').length, 0, '请求受理不伪造已授权');
    assert.match(dom.window.document.querySelector('[aria-label="截图权限"]').textContent, /系统弹窗/);
    screenshotPermissions.screenRecording = true;
    await act(async () => dom.window.document.querySelector('[aria-label="重新检查"]').click());
    assert.equal(permissionCalls.at(-1), 'refresh');
    assert.equal(screenshotButton().disabled, false);
    assert.equal(dom.window.document.querySelector('[aria-label="授权屏幕录制"]'), null);
    await act(async () => dom.window.document.querySelector('[aria-label="授权辅助功能"]').click());
    assert.equal(permissionCalls.at(-1), 'accessibility');
    assert.equal(screenshotButton().disabled, false);
    screenshotPermissions = { supported: false, screenRecording: true, accessibility: true, helperApp: '' };
    await act(async () => permissionController.refreshScreenshotPermissions());
    assert.equal(dom.window.document.querySelector('[aria-label="截图权限"]'), null);
    typingPermissions = { supported: false, accessibility: true, helperApp: '' };
    await act(async () => permissionController.refreshTypingPermissions());
    assert.equal(dom.window.document.querySelector('[aria-label="打字上屏权限"]'), null);
    assert.equal(dom.window.document.querySelector('.dsh-mouse-permissions'), null);
    assert.doesNotMatch(dom.window.document.body.textContent, /共享语音服务|语音服务 ·|声云 ASR|添加 ASR 服务/);
    const sidebarSwitch = () => dom.window.document.querySelector('[aria-label="侧边栏"]');
    assert.equal(sidebarSwitch().getAttribute('aria-checked'), 'true');
    await act(async () => sidebarSwitch().click());
    assert.equal(sidebarSwitch().getAttribute('aria-checked'), 'false');
    assert.equal(registrations.get('sidebar.panellist'), undefined);
    assert.equal(registrations.get('main:dsh-sonicloud-device-panel'), undefined);
    await act(async () => sidebarSwitch().click());
    assert.equal(sidebarSwitch().getAttribute('aria-checked'), 'true');
    assert.equal(registrations.get('sidebar.panellist').options.id, 'dsh-sonicloud-device-panel');
    assert.equal(registrations.get('main:dsh-sonicloud-device-panel').options.key, 'dsh-sonicloud-device-panel');
    const panelNode = dom.window.document.createElement('div');
    dom.window.document.body.append(panelNode);
    const panelRoot = createRoot(panelNode);
    try {
      const mounted = registrations.get('main:dsh-sonicloud-device-panel');
      await act(async () => panelRoot.render(React.createElement(mounted.component, { ...mounted.options.inject() })));
      assert.ok(dom.window.document.querySelector('.dsh-mouse-panel'));
      assert.match(dom.window.document.body.textContent, /侧边栏/);
      await act(async () => dom.window.document.querySelector('.dsh-mouse-panel [aria-label="侧边栏"]').click());
      assert.equal(registrations.get('sidebar.panellist'), undefined);
      await act(async () => sidebarSwitch().click()); // 从设置页恢复显示
      assert.equal(registrations.get('sidebar.panellist').options.id, 'dsh-sonicloud-device-panel');
    } finally { await act(async () => panelRoot.unmount()); }
    assert.equal(dom.window.document.querySelector('.dsh-mouse-services'), null);
    assert.equal(catalogCalls, 0);
    assert.doesNotMatch(await readFile('dist/client.js', 'utf8'), /getUserMedia|bindLongPress|AudioWorklet/);
    connectedDevices = await Promise.all(['0001', '0002'].map(async sn => ({ id: sn, sn, type: 'smart-mouse', name: '智能鼠标', identityConfirmed: true, connection: 'usb', battery: 86, dpiState: 'unknown', ...await deviceStore.get(sn) })));
    await act(async () => { events.push(devicesEvent()); });
    assert.match(dom.window.document.body.textContent, /2 台设备已连接/);
    assert.doesNotMatch(dom.window.document.body.textContent, /共享语音服务|语音服务 ·|声云 ASR|添加 ASR 服务/);
    assert.equal(catalogCalls, 0);
    assert.match(dom.window.document.body.textContent, /长按语音打字，松手自动将文字填充到 AI 对话输入框/);
    assert.equal(dom.window.document.querySelector('[aria-label="AI 键动作"]'), null);
    const autoSendSwitch = () => dom.window.document.querySelector('[aria-label="自动发送"]');
    assert.equal(autoSendSwitch().getAttribute('aria-checked'), 'true');
    assert.match(autoSendSwitch().closest('.dsh-mouse-row').textContent, /AI 键/);
    await act(async () => autoSendSwitch().click());
    assert.equal(autoSendSwitch().getAttribute('aria-checked'), 'false');
    assert.equal((await deviceStore.get('0001')).preferences.aiAutoSend, false);
    assert.equal((await deviceStore.get('0002')).preferences.aiAutoSend, true);
    await act(async () => reportDpi('0001', '800', 0));
    assert.equal(dom.window.document.querySelector('[aria-label="DPI"]').textContent, '800');
    await act(async () => reportDpi('0002', '1200', 1));
    assert.equal(dom.window.document.querySelector('[aria-label="DPI"]').textContent, '800');
    for (const [label, count, excluded] of [
      ['识别语言', 43, languageKey({ language: 'zh_cn', accent: 'hakkanese', rlang: '' })],
      ['翻译源语言', 27, 'mn'], ['翻译目标语言', 28, 'ii'],
      ['M 键动作', 6, 'backHome'],
    ]) {
      await act(async () => dom.window.document.querySelector(`[aria-label="${label}"]`).click());
      const options = [...dom.window.document.querySelectorAll('[role="menuitem"]')];
      assert.equal(options.length, count);
      assert.ok(options.every(item => item.dataset.value !== excluded));
      if (label === '翻译目标语言') assert.ok(options.some(item => item.dataset.value === 'mn'));
      await act(async () => dom.window.document.querySelector(`[aria-label="${label}"]`).click());
    }
    const setField = async (label, value) => {
      await act(async () => dom.window.document.querySelector(`[aria-label="${label}"]`).click());
      const option = [...dom.window.document.querySelectorAll('[role="menuitem"]')].find(item => item.dataset.value === value);
      assert.ok(option && !option.disabled);
      await act(async () => option.click());
    };
    await setField('M 键动作', 'openWebUrl');
    await act(async () => linkInputProps.onChange({ target: { value: 'https://' } }));
    assert.equal(dom.window.document.querySelector('[role="alert"]'), null);
    assert.doesNotMatch(dom.window.document.querySelector('.dsh-mouse-key-group').textContent, /链接地址|地址尚未保存/);
    const blurLink = () => dom.window.document.querySelector('[aria-label="一键链接 URL"]').dispatchEvent(new dom.window.FocusEvent('focusout', { bubbles: true }));
    await act(async () => blurLink());
    assert.equal(dom.window.document.querySelector('[data-test-toast]'), null);
    const confirmLink = () => [...dom.window.document.querySelectorAll('.dsh-mouse-link-controls button')].find(button => button.textContent === '确认').click();
    await act(async () => confirmLink());
    assert.match(dom.window.document.querySelector('[data-test-toast]').textContent, /未保存.*HTTP/);
    assert.equal(dom.window.document.querySelector('.dsh-mouse-form [role="alert"]'), null);
    assert.equal((await deviceStore.get('0001')).preferences.mAction, 'enter');
    await act(async () => dom.window.document.querySelector('[data-test-toast] button').click());
    await act(async () => linkInputProps.onChange({ target: { value: 'www.google.com' } }));
    await act(async () => { events.push(devicesEvent()); });
    assert.equal(dom.window.document.querySelector('[aria-label="一键链接 URL"]').value, 'www.google.com');
    await act(async () => reportDpi('0001', '2400', 3));
    assert.equal(dom.window.document.querySelector('[aria-label="DPI"]').textContent, '2400');
    assert.equal(dom.window.document.querySelector('[aria-label="一键链接 URL"]').value, 'www.google.com');
    assert.equal((await deviceStore.get('0001')).preferences.linkUrl, '');
    const draftInput = dom.window.document.querySelector('input[type=url]');
    draftInput.attachEvent = () => {}; draftInput.detachEvent = () => {};
    draftInput.focus();
    const beforeSwitch = await deviceStore.get('0001');
    const registrationCount = registrations.size;
    for (const language of Object.keys(dictionaries)) {
      await act(async () => {
        form.update({ revision: form.getSnapshot().revision + 1, value: { preference: language } });
        locale.update({ active: language });
      });
      assert.equal(dom.window.document.querySelector('input[type=url]'), draftInput, '切换不重新挂载输入框');
      assert.equal(dom.window.document.activeElement, draftInput);
      assert.equal(draftInput.value, 'www.google.com');
      assert.equal(draftInput.getAttribute('aria-label'), translate(language, 'keys.linkUrl'));
      assert.equal(dom.window.document.querySelector('h2').textContent, translate(language, 'app.title'));
      assert.equal(settings.options.label(), translate(language, 'app.title'));
      assert.equal(panelRow.options.label(), translate(language, 'app.title'));
      assert.equal(registrations.size, registrationCount);
      assert.deepEqual(await deviceStore.get('0001'), beforeSwitch, '语言变化不保存设备配置');
    }
    await act(async () => { form.update({ revision: 20, value: { preference: 'zh' } }); locale.update({ active: 'zh' }); });
    await act(async () => blurLink());
    assert.equal((await deviceStore.get('0001')).preferences.linkUrl, '');
    assert.equal(dom.window.document.querySelector('[data-test-toast]'), null);
    await act(async () => confirmLink());
    assert.equal((await deviceStore.get('0001')).preferences.linkUrl, 'www.google.com', dom.window.document.querySelector('[role="alert"]')?.textContent);
    assert.equal((await deviceStore.get('0001')).preferences.mAction, 'openWebUrl');
    assert.match(dom.window.document.querySelector('[data-test-toast]').textContent, /链接设置成功，已生效/);
    assert.equal(settings.options.inject().controller.snapshot().toast.kind, 'success');
    assert.equal(dom.window.document.querySelector('.dsh-mouse-form [role="alert"]'), null);
    await act(async () => dom.window.document.querySelector('[data-test-toast] button').click());
    await setField('M 键动作', 'speechSearch');
    await setField('搜索引擎', 'https://www.bing.com/search?q=');
    assert.doesNotMatch(dom.window.document.body.textContent, /保存设备设置|重新加载/);
    assert.equal((await deviceStore.get('0001')).preferences.mAction, 'speechSearch');
    assert.equal((await deviceStore.get('0002')).preferences.mAction, 'enter');
    await act(async () => dom.window.document.querySelector('[aria-label="下一台设备"]').click());
    assert.equal(dom.window.document.querySelector('[aria-label="DPI"]').textContent, '1200');
    assert.equal(autoSendSwitch().getAttribute('aria-checked'), 'true');
    assert.equal(dom.window.document.querySelector('[aria-label="M 键动作"]').textContent, '回车');
    assert.match(dom.window.document.body.textContent, /0002/);
    await act(async () => dom.window.document.querySelector('[aria-label="上一台设备"]').click());
    assert.equal(autoSendSwitch().getAttribute('aria-checked'), 'false');
    assert.equal(dom.window.document.querySelector('[aria-label="搜索引擎"]').textContent, 'bing');

    await act(async () => dom.window.document.querySelector('[aria-label="标点符号"]').click());
    assert.equal((await deviceStore.get('0001')).preferences.punctuation, false);
    await act(async () => dom.window.document.querySelector('.dsh-mouse-reset').click());
    assert.equal(autoSendSwitch().getAttribute('aria-checked'), 'true');
    assert.deepEqual((await deviceStore.get('0001')).preferences, defaultPreferences());
    assert.deepEqual((await deviceStore.get('0002')).preferences, { ...defaultPreferences(), dpi: '1200' });

    connectedDevices = [{ ...connectedDevices[0], id: '0003', sn: '0003', revision: 0, preferences: {
      ...defaultPreferences(), recognition: { language: 'zh_cn', accent: 'hakkanese', rlang: '' }, from: 'mn', to: 'ii', punctuation: false,
    } }];
    await act(async () => { events.push(devicesEvent()); });
    assert.match(dom.window.document.body.textContent, /原语言选项已不再支持/);
    assert.equal(dom.window.document.querySelector('[aria-label="识别语言"]').textContent, '请重新选择');
    await setField('识别语言', languageKey(defaultPreferences().recognition));
    await setField('翻译源语言', 'cn');
    await setField('翻译目标语言', 'en');
    assert.doesNotMatch(dom.window.document.body.textContent, /原语言选项已不再支持/);
    assert.deepEqual((await deviceStore.get('0003')).preferences, { ...defaultPreferences(), punctuation: false });
    const controller = settings.options.inject().controller;
    await act(async () => controller.event({ type: 'notice', message: msg('error.auth') }));
    assert.equal(dom.window.document.querySelectorAll('[data-test-toast]').length, 1);
    assert.match(dom.window.document.querySelector('[data-test-toast]').textContent, /鉴权失败/);
    await act(async () => locale.update({ active: 'de' }));
    assert.ok(dom.window.document.querySelector('[data-test-toast]').textContent.includes(translate('de', 'error.auth')));
    await act(async () => locale.update({ active: 'zh' }));
    await act(async () => dom.window.document.querySelector('[data-test-toast] button').click());
    assert.equal(dom.window.document.querySelector('[data-test-toast]'), null);

  } finally {
    events.end(); await act(async () => { root.unmount(); overlayRoot.unmount(); }); await dispose();
    assert.equal(remoteDisposed, true); assert.equal(dom.window.document.querySelector('[data-dsh-asr]'), null);
    dom.window.close(); globalThis.window = original.window; globalThis.document = original.document; globalThis.IS_REACT_ACT_ENVIRONMENT = original.act;
  }
});
