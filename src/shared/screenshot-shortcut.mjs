import { z } from 'zod';
import { message as msg } from './i18n.mjs';

const modifierOrder = ['Control', 'Alt', 'Shift', 'Meta'];
const namedKeys = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown',
  'Insert', 'Delete', 'Backspace', 'Space', 'Tab', 'Enter', 'Escape'];
export const shortcutBindingSchema = z.object({
  code: z.string().refine(code => /^(?:Key[A-Z]|Digit[0-9]|F(?:[1-9]|10|11))$/.test(code) || namedKeys.includes(code)),
  modifiers: z.array(z.enum(modifierOrder)).min(1).max(4).refine(value => new Set(value).size === value.length),
}).strict();
export const shortcutStateSchema = z.object({
  supported: z.boolean(), platform: z.enum(['win32', 'darwin', 'other']),
  binding: shortcutBindingSchema.nullable(), registered: z.boolean(), error: z.string().max(4096),
}).strict();

export function normalizeShortcut(input, platform) {
  if (input === null) return null;
  const result = shortcutBindingSchema.safeParse(input);
  if (!result.success || !['win32', 'darwin'].includes(platform)) throw new Error(msg('shortcut.invalid'));
  const { code } = result.data;
  const modifiers = modifierOrder.filter(modifier => result.data.modifiers.includes(modifier));
  const has = modifier => modifiers.includes(modifier);
  if (!has('Control') && !has('Alt') && !has('Meta')) throw new Error(msg('shortcut.invalid'));
  if (platform === 'win32' && (has('Meta') || (has('Alt') && ['Tab', 'Escape', 'F4'].includes(code))
    || (has('Control') && code === 'Escape') || (has('Control') && has('Alt') && code === 'Delete')))
    throw new Error(msg('shortcut.invalid'));
  if (platform === 'darwin' && has('Meta') && (['Tab', 'Space'].includes(code)
    || (has('Alt') && code === 'Escape') || (!has('Alt') && ['KeyQ', 'KeyH'].includes(code))))
    throw new Error(msg('shortcut.invalid'));
  return { code, modifiers };
}

export function bindingFromEvent(event, platform) {
  if (!event || event.isComposing || event.repeat || event.getModifierState?.('AltGraph'))
    throw new Error(msg('shortcut.invalid'));
  return normalizeShortcut({ code: event.code, modifiers: modifierOrder.filter(modifier => ({
    Control: event.ctrlKey, Alt: event.altKey, Shift: event.shiftKey, Meta: event.metaKey,
  })[modifier]) }, platform);
}

export function formatShortcut(binding, platform) {
  if (!binding) return '';
  const value = normalizeShortcut(binding, platform);
  const labels = platform === 'darwin' ? { Control: '⌃', Alt: '⌥', Shift: '⇧', Meta: '⌘' }
    : { Control: 'Ctrl', Alt: 'Alt', Shift: 'Shift', Meta: 'Win' };
  const keys = { ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓', Escape: 'Esc',
    Backspace: 'Backspace', Space: 'Space', PageUp: 'PageUp', PageDown: 'PageDown' };
  const key = /^(?:Key|Digit)/.test(value.code) ? value.code.replace(/^(?:Key|Digit)/, '') : keys[value.code] ?? value.code;
  return [...value.modifiers.map(modifier => labels[modifier]), key].join(platform === 'darwin' ? ' ' : ' + ');
}
