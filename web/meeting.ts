import { $, button, icon, label, notice } from './ui';

const meeting = $('#meeting');
const stage = $('#stage');
const participants = button('showPeople');
const confirm = button('confirmLeave');
const windowMode = 'Browser full screen is unavailable. Using the window instead.';
let timer = 0;

function promptLeave(open: boolean) {
  confirm.hidden = !open;
  button('leave').setAttribute('aria-expanded', String(open));
}
function hideControls() {
  if (
    !confirm.hidden ||
    document.querySelector(
      'dialog[open], nav :focus-visible, header :focus-visible, .tile :focus-visible',
    ) ||
    (matchMedia('(hover: hover)').matches &&
      document.querySelector('nav:hover, header button:hover, .tile button:hover'))
  )
    return;
  document.body.classList.remove('controls-visible');
}
export function revealControls() {
  if (meeting.hidden) return;
  document.body.classList.add('controls-visible');
  window.clearTimeout(timer);
  timer = window.setTimeout(hideControls, 2600);
}

document.addEventListener('pointermove', revealControls);
document.addEventListener('close', revealControls, true);
document.addEventListener('pointerdown', (event) => {
  if (!(event.target as Element).closest('#hangup')) promptLeave(false);
  revealControls();
});
document.documentElement.addEventListener('pointerleave', (e) => {
  if (e.pointerType === 'mouse') hideControls();
});
document.addEventListener('keydown', (event) => {
  if (meeting.hidden) return;
  if (event.key === 'Tab') revealControls();
  if (event.key === 'Escape' && !document.querySelector('dialog[open]')) {
    if (!confirm.hidden) {
      promptLeave(false);
      button('leave').focus();
    } else if (!$('#chat').hidden) button('closeChat').click();
    else if (!document.fullscreenElement) focusTile();
  }
});
document.addEventListener('focusin', (event) => {
  if ((event.target as Element).closest('header, nav, .tile')) revealControls();
});
button('leave').onclick = () => {
  promptLeave(confirm.hidden);
  if (!confirm.hidden) confirm.focus({ preventScroll: true });
};

function showPeople(show: boolean) {
  stage.classList.toggle('show-people', show);
  participants.setAttribute('aria-pressed', String(show));
  participants.classList.toggle('on', show);
  label(participants, show ? 'Hide participants' : 'Show participants');
}
participants.onclick = () => showPeople(!stage.classList.contains('show-people'));

let focused: HTMLElement | undefined;
function focusTile(tile?: HTMLElement) {
  if (focused) {
    focused.classList.remove('focused');
    if ($('#notice').textContent === windowMode) notice('');
    const btn = focused.querySelector<HTMLButtonElement>('.expand')!;
    btn.replaceChildren(icon('Maximize'));
    label(btn, 'Full screen');
  }
  focused = tile;
  if (tile) {
    tile.classList.add('focused');
    const btn = tile.querySelector<HTMLButtonElement>('.expand')!;
    btn.replaceChildren(icon('Minimize'));
    label(btn, 'Exit full screen');
  }
}

export async function fullScreen(tile: HTMLElement) {
  const close = focused === tile;
  focusTile(close ? undefined : tile);
  try {
    if (close && document.fullscreenElement) await document.exitFullscreen();
    // Keep chat, controls and dialogs in the fullscreen subtree.
    if (!close && !document.fullscreenElement && document.fullscreenEnabled)
      await document.documentElement.requestFullscreen();
  } catch {
    if (focused === tile) notice(windowMode);
  }
  revealControls();
}
document.addEventListener('fullscreenchange', () => {
  if (!document.fullscreenElement) focusTile();
  revealControls();
});

export function updateStage() {
  const screens = $('#screens');
  const sharing = screens.childElementCount > 0;
  if (screens.hidden === sharing) {
    screens.hidden = !sharing;
    participants.hidden = !sharing;
    showPeople(false);
    revealControls();
  }
  if (focused && (!focused.isConnected || (sharing && !focused.classList.contains('screen')))) {
    focusTile();
    if (document.fullscreenElement) void document.exitFullscreen();
  }
}
export function resetControls() {
  window.clearTimeout(timer);
  promptLeave(false);
  showPeople(false);
  focusTile();
  document.body.classList.remove('controls-visible');
}
