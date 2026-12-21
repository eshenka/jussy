import { $, avatar, button, icon, input, label, notice, preference, storePreference } from './ui';
import { Call, chime, enableAudio, media } from './media';
import { Attachments, type Attachment } from './attachments';
import { inCodeBlock, messageBody, toggleEmojis } from './chat';
import { revealControls, resetControls } from './meeting';

const lobby = $('#lobby');
const meeting = $('#meeting');
const chat = $('#chat');
const messages = $('#messages');
const historyBox = $('#history');
const draft = $<HTMLTextAreaElement>('textarea');
const room = input('room');
const password = input('password');
const error = $('#error');
const submit = button('submit');
const user = input('user');
let socket: WebSocket | undefined;
let call: Call | undefined;
let attachments: Attachments | undefined;
let popup: Window | null = null;
const pathFor = (name: string) => '/' + encodeURIComponent(name);
function readRoom() {
  // Upgrade bookmarks from earlier releases.
  if (location.pathname === '/') return new URLSearchParams(location.search).get('room')?.trim() || '';
  try {
    return decodeURIComponent(location.pathname.slice(1));
  } catch {
    return '';
  }
}
function selectRoom(name: string) {
  room.value = name;
  history.replaceState(null, '', pathFor(name));
  updateSubmit();
}
function updateSubmit() {
  submit.textContent = room.value.trim() ? 'Join meeting' : 'Start meeting';
  error.hidden = true;
}

function recentlyVisited(username: string): string[] {
  try {
    const list = JSON.parse(preference('rooms.' + username) || '[]');
    return Array.isArray(list) ? list.filter((name) => typeof name === 'string').slice(0, 5) : [];
  } catch {
    return [];
  }
}
function remember(username: string, name: string) {
  storePreference('user', username);
  const recent = recentlyVisited(username).filter((r) => r !== name);
  storePreference('rooms.' + username, JSON.stringify([name, ...recent].slice(0, 5)));
}
function updateUser() {
  const name = user.value.trim();
  $<HTMLImageElement>('#preview .avatar').src = avatar(name).src;
  const recent = recentlyVisited(name);
  $('#recent').hidden = !recent.length;
  const shortcuts = $('#shortcuts');
  shortcuts.replaceChildren();
  for (const target of recent) {
    const row = document.createElement('div');
    const link = document.createElement('a');
    link.href = pathFor(target);
    const text = document.createElement('span');
    text.textContent = target;
    link.append(icon('History'), text);
    link.onclick = (event) => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      if (socket) return;
      selectRoom(target);
      if (password.value) $<HTMLFormElement>('#login').requestSubmit();
      else password.focus();
    };
    const remove = document.createElement('button');
    label(remove, 'Remove ' + target + ' from recent rooms');
    remove.append(icon('X'));
    remove.onclick = () => {
      storePreference('rooms.' + name, JSON.stringify(recent.filter((r) => r !== target)));
      updateUser();
    };
    row.append(link, remove);
    shortcuts.append(row);
  }
}
label(button('party'), 'Watch together on wparty.net');
room.oninput = updateSubmit;
user.oninput = updateUser;
user.value = preference('user');
selectRoom(readRoom());
updateUser();

function reveal(show: boolean) {
  password.type = show ? 'text' : 'password';
  button('reveal').replaceChildren(icon(show ? 'EyeOff' : 'Eye'));
  label(button('reveal'), show ? 'Hide password' : 'Show password');
}
button('reveal').onclick = () => reveal(password.type === 'password');

function send(event: object) {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(event));
}

function reset(reason = '', leavingPage = false) {
  socket?.close();
  socket = undefined;
  if (call) {
    attachments?.close();
    attachments = undefined;
    toggleEmojis(false);
    call.close();
    resetControls();
    call = undefined;
    if (!reason && !leavingPage) selectRoom('');
    if (!leavingPage) updateUser();
    document.querySelectorAll('dialog[open]').forEach((d) => (d as HTMLDialogElement).close());
    if (document.fullscreenElement) void document.exitFullscreen();
    draft.value = '';
    messages.replaceChildren();
    button('toggleChat').classList.remove('unread');
    popup?.close();
    popup = null;
    button('party').disabled = false;
    meeting.hidden = $('nav').hidden = true;
    lobby.hidden = false;
    document.title = 'Jussy';
    notice('');
  }
  submit.disabled = false;
  error.textContent = reason;
  error.hidden = !reason;
}

function toggleChat(open: boolean) {
  toggleEmojis(false);
  chat.hidden = !open;
  button('toggleChat').classList.toggle('on', open);
  button('toggleChat').classList.remove('unread');
  if (open) {
    historyBox.scrollTop = historyBox.scrollHeight;
    draft.focus();
  }
}
button('toggleChat').onclick = () => toggleChat(chat.hidden);
button('closeChat').onclick = () => toggleChat(false);
button('confirmLeave').onclick = () => reset();
button('party').onclick = () => {
  popup = window.open('about:blank', '_blank');
  if (popup) {
    popup.opener = null;
    popup.document.title = 'Opening Wparty…';
    popup.document.body.textContent = 'Opening Wparty…';
  }
  button('party').disabled = true;
  send({ type: 'party' });
};

type ChatMessage = { id: number; user: string; body: string; time: number; file?: Attachment };
function message(row: ChatMessage) {
  const block = document.createElement('article');
  block.classList.toggle('mine', row.user === call?.self.name);
  block.dataset.id = String(row.id);
  const author = document.createElement('strong');
  author.textContent = row.user;
  const time = document.createElement('time');
  const date = new Date(row.time * 1000);
  time.dateTime = date.toISOString();
  time.textContent = date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
  const text = messageBody(row.body);
  if (row.file && attachments) text.append(attachments.render(row.id, row.file));
  const face = document.createElement('img');
  face.alt = '';
  face.src = avatar(row.user).src;
  block.append(face, author, time, text);
  return block;
}
button('older').onclick = () => {
  button('older').disabled = true;
  send({ type: 'history', before: Number(messages.querySelector('article')?.dataset.id) });
};
const write = $<HTMLFormElement>('#write');
write.onsubmit = (e) => {
  e.preventDefault();
  toggleEmojis(false);
  if (attachments?.send(draft.value)) return;
  if (!draft.value.trim()) return;
  send({ type: 'chat', body: draft.value });
  draft.value = '';
  draft.focus();
};
draft.onkeydown = (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    if (inCodeBlock() && !e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    write.requestSubmit();
  }
};

$('#login').onsubmit = (e) => {
  e.preventDefault();
  if (socket) return;
  if (!window.isSecureContext) {
    error.hidden = false;
    error.textContent = 'Open this meeting over HTTPS or localhost to sign in.';
    return;
  }
  enableAudio();
  let myId: number;
  const credentials = { room: room.value.trim(), user: user.value.trim(), password: password.value };
  error.hidden = true;
  submit.disabled = true;
  const ws = (socket = new WebSocket(
    (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/_/live',
  ));
  const timer = window.setTimeout(() => {
    if (!call && socket === ws) reset('Connection timed out. Try again.');
  }, 22000);
  ws.onopen = () => send({ ...credentials, media: media() });
  ws.onclose = () => {
    window.clearTimeout(timer);
    if (socket === ws) reset('Connection lost. Please try again.');
  };
  ws.onmessage = (event) => {
    if (socket !== ws) return;
    const data = JSON.parse(event.data);
    if (data.type === 'error') {
      if (call) notice(data.message);
      else reset(data.message);
      return;
    }
    if (data.type === 'joined') {
      window.clearTimeout(timer);
      password.value = credentials.password = '';
      reveal(false);
      myId = data.id;
      const name = data.room;
      user.value = credentials.user;
      selectRoom(name);
      remember(credentials.user, name);
      attachments = new Attachments(data.token, data.maxFileBytes);
      document.title = name + ' · Jussy';
      lobby.hidden = true;
      meeting.hidden = $('nav').hidden = false;
      call = new Call(data.ice, send, data.peers, credentials.user);
      revealControls();
      toggleChat(false);
    }
    if (!call) return;
    const peer = call.peers.get(data.id);
    switch (data.type) {
      case 'enter':
        call.add(data);
        chime('enter');
        break;
      case 'leave':
        call.remove(data.id);
        chime('leave');
        break;
      case 'signal':
        peer?.receive(data.data);
        break;
      case 'media':
        if (peer) {
          peer.person.media = data.media;
          peer.render();
        }
        break;
      case 'history': {
        const height = historyBox.scrollHeight;
        messages.prepend(...data.messages.map(message));
        button('older').hidden = !data.more;
        button('older').disabled = false;
        historyBox.scrollTop += historyBox.scrollHeight - height;
        break;
      }
      case 'chat':
        messages.append(message(data.message));
        if (data.id !== myId) chime('chat');
        if (chat.hidden) button('toggleChat').classList.add('unread');
        else historyBox.scrollTop = historyBox.scrollHeight;
        break;
      case 'party':
        button('party').disabled = false;
        if (!data.url) {
          popup?.close();
          notice('Wparty is unavailable. Try again later.');
        } else if (popup && !popup.closed) popup.location.replace(data.url);
        else notice('Your browser blocked the new tab. ', data.url);
        popup = null;
        break;
    }
  };
};
window.addEventListener('pagehide', () => reset('', true));
