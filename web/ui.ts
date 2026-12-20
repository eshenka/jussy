import { blobatar, palette, traits } from 'blobatar';
import {
  createElement,
  History,
  Users,
  Eye,
  EyeOff,
  Copy,
  LockKeyhole,
  Maximize,
  MessageSquare,
  Mic,
  MicOff,
  MonitorUp,
  MonitorOff,
  Phone,
  Popcorn,
  Send,
  Settings,
  User,
  Video,
  VideoOff,
  Volume2,
  X,
} from 'lucide';

const icons = {
  History,
  Users,
  Eye,
  EyeOff,
  Copy,
  LockKeyhole,
  Maximize,
  MessageSquare,
  Mic,
  MicOff,
  MonitorUp,
  MonitorOff,
  Phone,
  Popcorn,
  Send,
  Settings,
  User,
  Video,
  VideoOff,
  Volume2,
  X,
};

export const $ = <T extends HTMLElement = HTMLElement>(selector: string) =>
  document.querySelector<T>(selector)!;
export const button = (id: string) => $<HTMLButtonElement>('#' + id);
export const input = (id: string) => $<HTMLInputElement>('#' + id);
export const icon = (name: keyof typeof icons) => createElement(icons[name], { 'aria-hidden': 'true' });

export function label(el: HTMLElement, text: string) {
  el.title = text;
  el.setAttribute('aria-label', text);
}

for (const el of document.querySelectorAll<HTMLElement>('[data-icon]')) {
  el.replaceWith(icon(el.dataset.icon as keyof typeof icons));
}
for (const el of document.querySelectorAll<HTMLButtonElement>('button[aria-label]')) {
  el.title = el.getAttribute('aria-label')!;
}
for (const dialog of document.querySelectorAll('dialog')) {
  dialog.querySelector('button')!.onclick = () => dialog.close();
}
let timer: number;
export function notice(text: string, url?: string) {
  const box = $('#notice');
  window.clearTimeout(timer);
  box.hidden = !text;
  box.textContent = text;
  if (url) {
    const link = document.createElement('a');
    link.href = url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = 'Open Wparty';
    box.append(link);
  }
  timer = window.setTimeout(() => (box.hidden = true), url ? 20000 : 4500);
}

export async function expand(el: HTMLElement) {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await el.requestFullscreen();
  } catch {
    notice('Full screen is unavailable in this browser.');
  }
}

export function avatar(name: string) {
  const hue = name ? traits(name, false).num('hue', 0, 360) : 85;
  const colors = palette(hue, true, name ? 0.48 : 0.85);
  const svg = blobatar(name || 'Guest', {
    palette: colors,
    normalize: !name,
    traits: name ? undefined : { shape: 0.95, 'eye.gap': 0.3 },
  });
  return { src: 'data:image/svg+xml,' + encodeURIComponent(svg), color: colors.head! };
}

export function preference(key: string): string {
  try {
    return localStorage.getItem('jussy.' + key) || '';
  } catch {
    return '';
  }
}
export function storePreference(key: string, value: string) {
  try {
    localStorage.setItem('jussy.' + key, value);
  } catch {
    /* Private browsing may disable storage. */
  }
}
