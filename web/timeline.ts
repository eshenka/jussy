import { $, avatar, button } from './ui';
import { messageBody } from './chat';
import { Attachments, type Attachment } from './attachments';

type ChatMessage = { id: number; user: string; body: string; time: number; file?: Attachment };
const history = $('#history');
const messages = $('#messages');
const older = button('older');
const dayLabel = new Intl.DateTimeFormat(undefined, { dateStyle: 'long' });
const clock = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });

let scrollTimer = 0;
history.onscroll = () => {
  history.classList.add('scrolling');
  window.clearTimeout(scrollTimer);
  scrollTimer = window.setTimeout(() => history.classList.remove('scrolling'), 750);
};

export class Timeline {
  private state: 'idle' | 'loading' | 'ready' = 'idle';
  private faces = new Map<string, ReturnType<typeof avatar>>();

  constructor(
    private username: string,
    private attachments: Attachments,
    private send: (event: object) => void,
  ) {
    older.hidden = true;
    older.onclick = () => {
      older.disabled = true;
      const first = messages.querySelector('article');
      send({ type: 'history', before: first ? Number(first.dataset.id) : undefined });
    };
  }

  open() {
    if (this.state === 'idle') {
      this.state = 'loading';
      this.send({ type: 'history' });
    }
    history.scrollTop = history.scrollHeight;
  }

  history(rows: ChatMessage[], more: boolean) {
    const height = history.scrollHeight;
    const initial = this.state !== 'ready';
    this.state = 'ready';
    for (let i = rows.length - 1; i >= 0; i--) this.insert(rows[i], true);
    older.hidden = !more;
    older.disabled = false;
    if (initial) history.scrollTop = history.scrollHeight;
    else history.scrollTop += history.scrollHeight - height;
  }

  failed() {
    if (this.state === 'loading') this.state = 'idle';
    older.hidden = false;
    older.disabled = false;
  }

  append(row: ChatMessage) {
    // The first history response already contains events queued before it.
    if (this.state !== 'ready') return;
    const atBottom = history.scrollHeight - history.clientHeight - history.scrollTop < 8;
    this.insert(row, false);
    if (atBottom || row.user === this.username) history.scrollTop = history.scrollHeight;
  }

  private insert(row: ChatMessage, prepend: boolean) {
    const date = new Date(row.time * 1000);
    const day = dayLabel.format(date);
    let group = prepend ? messages.firstElementChild : messages.lastElementChild;
    if (group?.firstElementChild?.textContent !== day) {
      group = document.createElement('section');
      group.className = 'day';
      const divider = document.createElement('div');
      divider.className = 'date';
      divider.textContent = day;
      group.append(divider);
      if (prepend) messages.prepend(group);
      else messages.append(group);
    }

    const block = document.createElement('article');
    block.classList.toggle('mine', row.user === this.username);
    block.dataset.id = String(row.id);
    block.dataset.user = row.user;
    const face = this.faces.get(row.user) ?? avatar(row.user);
    this.faces.set(row.user, face);
    block.style.setProperty('--author', face.color);

    // Reconcile the boundary even when the previous page ended mid-conversation.
    const neighbor = prepend ? group.children[1] : group.lastElementChild;
    const same = neighbor?.getAttribute('data-user') === row.user;
    if (prepend && same) {
      block.append(neighbor.querySelector('.sender')!);
    } else if (!same) {
      const sender = document.createElement('div');
      sender.className = 'sender';
      const image = document.createElement('img');
      image.src = face.src;
      image.alt = '';
      sender.append(image, row.user);
      block.append(sender);
    }

    const file = row.file && this.attachments.render(row.id, row.file);
    if (file && row.file?.image) {
      file.title = clock.format(date);
      block.append(file);
    }
    if (row.body || !row.file?.image) {
      const text = messageBody(row.body);
      if (file && !row.file?.image) text.append(file);
      const time = document.createElement('time');
      time.dateTime = date.toISOString();
      time.textContent = clock.format(date);
      text.append(time);
      block.append(text);
    }
    if (prepend) group.firstElementChild!.after(block);
    else group.append(block);
  }

  close() {
    older.onclick = null;
    messages.replaceChildren();
    window.clearTimeout(scrollTimer);
    history.classList.remove('scrolling');
  }
}
