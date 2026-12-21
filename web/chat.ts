import { $, button, icon, label, notice, preference, storePreference } from './ui';

const chat = $('#chat');
const handle = $('#resizeChat');
const draft = $<HTMLTextAreaElement>('#write textarea');

function resize(width: number, save = false) {
  const max = Math.min(800, window.innerWidth - 24);
  const min = Math.min(300, max);
  width = Math.round(Math.max(min, Math.min(max, width)));
  chat.style.width = width + 'px';
  handle.setAttribute('aria-valuemin', String(min));
  handle.setAttribute('aria-valuemax', String(max));
  handle.setAttribute('aria-valuenow', String(width));
  if (save) storePreference('chatWidth', String(width));
}
function restoreSize() {
  resize(Number(preference('chatWidth')) || 404);
}
restoreSize();
window.addEventListener('resize', restoreSize);

let start = 0;
handle.onpointerdown = (e) => {
  if (e.button !== 0) return;
  start = chat.offsetWidth + e.clientX;
  handle.setPointerCapture(e.pointerId);
};
handle.onpointermove = (e) => {
  if (handle.hasPointerCapture(e.pointerId)) resize(start - e.clientX);
};
handle.onlostpointercapture = () => resize(chat.offsetWidth, true);
handle.ondblclick = () => resize(404, true);
handle.onkeydown = (e) => {
  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
    e.preventDefault();
    resize(chat.offsetWidth + (e.key === 'ArrowLeft' ? 20 : -20), true);
  }
};

const fence = '```';
button('formatCode').onclick = () => {
  const { selectionStart: start, selectionEnd: end } = draft;
  const prefix = (start && draft.value[start - 1] !== '\n' ? '\n' : '') + fence + '\n';
  const suffix = '\n' + fence + '\n';
  if (draft.value.length + prefix.length + suffix.length > draft.maxLength) {
    notice('Message is too long to add a code block.');
    return;
  }
  draft.setRangeText(prefix + draft.value.slice(start, end) + suffix, start, end);
  draft.focus();
  draft.setSelectionRange(start + prefix.length, end + prefix.length);
};

function copyButton(code: string, inline = false) {
  const copy = document.createElement('button');
  copy.type = 'button';
  copy.className = inline ? 'snippet' : 'copy-code';
  label(copy, 'Copy code');
  const content = document.createElement('code');
  content.textContent = code;
  if (inline) copy.append(content);
  copy.append(icon('Copy'));
  copy.onclick = async () => {
    try {
      await navigator.clipboard.writeText(code);
      copy.querySelector('svg')!.replaceWith(icon('Check'));
      label(copy, 'Copied');
      window.setTimeout(() => {
        copy.querySelector('svg')!.replaceWith(icon('Copy'));
        label(copy, 'Copy code');
      }, 1400);
    } catch {
      notice('Clipboard access is unavailable. Select the code to copy it.');
    }
  };
  return copy;
}

// Treat all received text as untrusted. Only explicit HTTP(S) links become anchors.
function paragraph(body: string) {
  const p = document.createElement('p');
  let cursor = 0;
  for (const match of body.matchAll(/`([^`\n]+)`|(?:https?:\/\/|www\.)[^\s<>"`]+/gi)) {
    p.append(body.slice(cursor, match.index));
    cursor = match.index! + match[0].length;
    if (match[1]) {
      p.append(copyButton(match[1], true));
      continue;
    }
    const raw = match[0];
    let text = raw.replace(/[.,!?;:]+$/, '');
    if (text.endsWith(')') && !text.includes('(')) text = text.slice(0, -1);
    try {
      const url = new URL(/^www\./i.test(text) ? 'https://' + text : text);
      if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error();
      const a = document.createElement('a');
      a.href = url.href;
      a.textContent = text;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      p.append(a, raw.slice(text.length));
    } catch {
      p.append(raw);
    }
  }
  p.append(body.slice(cursor));
  return p;
}

export function messageBody(body: string) {
  const content = document.createElement('div');
  content.className = 'body';
  let cursor = 0;
  for (const match of body.matchAll(/```(?:([\w.+#-]*)\n)?([\s\S]*?)```/g)) {
    const before = body.slice(cursor, match.index).replace(/\n$/, '');
    if (before) content.append(paragraph(before));
    const snippet = match[2].replace(/\n$/, '');
    const block = document.createElement('div');
    block.className = 'code-block';
    const bar = document.createElement('div');
    bar.className = 'bar';
    bar.append(match[1] || 'Code', copyButton(snippet));
    const pre = document.createElement('pre');
    const code = document.createElement('code');
    code.textContent = snippet;
    pre.append(code);
    block.append(bar, pre);
    content.append(block);
    cursor = match.index! + match[0].length;
    if (body[cursor] === '\n') cursor++;
  }
  if (cursor < body.length) content.append(paragraph(body.slice(cursor)));
  return content;
}

export function inCodeBlock() {
  return draft.value.slice(0, draft.selectionStart).split(fence).length % 2 === 0;
}
