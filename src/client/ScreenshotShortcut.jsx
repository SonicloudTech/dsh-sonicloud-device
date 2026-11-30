import React, { useEffect, useRef, useState } from 'react';
import { Button, Input, Modal } from '@deepseek-ai/dsh-client-ui-primitives';
import { bindingFromEvent, formatShortcut } from '../shared/screenshot-shortcut.mjs';
import { useLocale } from './use-locale.jsx';
import { message as msg } from '../shared/i18n.mjs';

export function ScreenshotShortcut({ controller, state }) {
  const { t, text } = useLocale();
  const [open, setOpen] = useState(false), [draft, setDraft] = useState(null), [error, setError] = useState('');
  const mounted = useRef(true), opened = useRef(false);
  const shortcut = state.screenshotShortcut;
  const platform = shortcut?.platform ?? 'other';
  const busy = state.screenshotShortcutBusy;
  const suggested = { code: 'KeyS', modifiers: platform === 'darwin' ? ['Shift', 'Meta'] : ['Control', 'Shift'] };
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; if (opened.current) void controller.endShortcutRecording(); };
  }, [controller]);
  useEffect(() => {
    if (open && !state.screenshotShortcutRecording) { opened.current = false; setOpen(false); }
  }, [open, state.screenshotShortcutRecording]);
  const close = async () => {
    if (busy) return;
    opened.current = false; setOpen(false); await controller.endShortcutRecording();
  };
  const begin = async () => {
    const current = controller.state.screenshotShortcut ?? await controller.refreshScreenshotShortcut();
    if (!current?.supported || !mounted.current) return;
    setDraft(current.binding); setError('');
    if (!await controller.beginShortcutRecording()) return;
    if (!mounted.current) { void controller.endShortcutRecording(); return; }
    opened.current = true; setOpen(true);
  };
  const save = async value => {
    if (!open || !state.screenshotShortcutRecording) return;
    setError('');
    if (await controller.setScreenshotShortcut(value)) {
      opened.current = false; setOpen(false); await controller.endShortcutRecording();
    }
  };
  const record = event => {
    if (!open || !state.screenshotShortcutRecording || busy || event.repeat || event.isComposing || event.nativeEvent?.isComposing || event.keyCode === 229) return;
    if (event.key === 'Tab' || event.key === 'Escape') return;
    event.preventDefault(); event.stopPropagation();
    if (['Control', 'Shift', 'Alt', 'Meta'].includes(event.key)) return;
    try { setDraft(bindingFromEvent(event, platform)); setError(''); }
    catch { setError(msg('shortcut.invalid')); }
  };
  return <>
    <div className="dsh-mouse-row dsh-mouse-screenshot">
      <div className="dsh-mouse-label"><span>{t('screenshot.title')}</span><p>{t('shortcut.help')}</p></div>
      <div className="dsh-mouse-controls">
        <span className={`dsh-mouse-shortcut-value${shortcut?.binding ? ' is-set' : ''}`}>{formatShortcut(shortcut?.binding ?? null, platform) || t('shortcut.unset')}</span>
        <Button aria-label={t('shortcut.configure')} disabled={busy || state.screenshotShortcutOpening || state.screenshotShortcutRecording || shortcut?.supported === false} onClick={() => { void begin(); }}>{state.screenshotShortcutOpening ? t('permission.checking') : t('shortcut.configure')}</Button>
      </div>
    </div>
    {!open && state.screenshotShortcutError && <p className="dsh-asr-error dsh-mouse-inline-message" role="alert">{text(state.screenshotShortcutError)}</p>}
    <Modal open={open} onClose={() => { void close(); }} title={t('shortcut.title')} closeLabel={t('panel.close')} description={t('shortcut.recordHelp')}
      className="dsh-mouse-shortcut-dialog" footer={<>
        <Button disabled={busy} onClick={() => { void save(null); }}>{t('shortcut.clear')}</Button>
        <Button disabled={busy} onClick={() => { void close(); }}>{t('panel.cancel')}</Button>
        <Button disabled={busy || !draft || !state.screenshotShortcutRecording} onClick={() => { void save(draft); }}>{busy ? t('shortcut.saving') : t('shortcut.save')}</Button>
      </>}>
      <Input aria-label={t('shortcut.record')} data-modal-autofocus readOnly disabled={busy || !state.screenshotShortcutRecording}
        value={formatShortcut(draft, platform)} placeholder={t('shortcut.record')} onKeyDown={record} className="dsh-mouse-shortcut-input" />
      <Button className="dsh-mouse-shortcut-suggested" disabled={busy || !state.screenshotShortcutRecording} onClick={() => { setDraft(suggested); setError(''); }}>{t('shortcut.suggested', { shortcut: formatShortcut(suggested, platform) })}</Button>
      {(error || state.screenshotShortcutError) && <p role="alert" className="dsh-asr-error dsh-mouse-inline-message">{text(error || state.screenshotShortcutError)}</p>}
    </Modal>
  </>;
}
