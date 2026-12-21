import { $, button, icon, input, label, notice } from './ui';

export type Attachment = { name: string; size: number; image: string | null };
const picker = input('file');
const pending = $('#pending');
const preview = $<HTMLImageElement>('#pending img');
const draft = $<HTMLTextAreaElement>('#write textarea');
const history = $('#history');
const endpoint = '/_/attachments';

function size(bytes: number) {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return Math.ceil(bytes / 1024) + ' KB';
  return Number((bytes / 1024 / 1024).toFixed(1)) + ' MB';
}

export class Attachments {
  private selected?: File;
  private controller = new AbortController();
  private request: RequestInit;
  private images = new IntersectionObserver(
    (entries) => {
      for (const { target, isIntersecting } of entries) {
        if (!isIntersecting) continue;
        this.images.unobserve(target);
        void this.loadImage(target as HTMLImageElement);
      }
    },
    { root: history, rootMargin: '200px' },
  );

  constructor(
    token: string,
    private maxBytes: number,
  ) {
    this.request = { headers: { Authorization: 'Bearer ' + token }, signal: this.controller.signal };
    label(button('attach'), 'Attach file (up to ' + size(maxBytes) + ')');
    button('attach').onclick = () => picker.click();
    picker.onchange = () => {
      if (picker.files?.length) this.select(picker.files[0]);
      picker.value = '';
    };
    button('removeFile').onclick = () => this.select();
    document.addEventListener(
      'paste',
      (event) => {
        if ($('#chat').hidden || draft.disabled || document.querySelector('dialog[open]')) return;
        const file = event.clipboardData?.files[0];
        if (!file) return;
        event.preventDefault();
        this.select(file);
      },
      { signal: this.controller.signal },
    );
  }

  private select(file?: File) {
    if (file && file.size > this.maxBytes) {
      notice('Choose a file up to ' + size(this.maxBytes) + '.');
      return;
    }
    this.selected = file;
    if (preview.src) URL.revokeObjectURL(preview.src);
    preview.removeAttribute('src');
    preview.hidden = true;
    pending.hidden = !file;
    if (file) {
      $('#pending span').textContent = file.name + ' · ' + size(file.size);
      if (file.type.startsWith('image/')) {
        preview.onerror = () => (preview.hidden = true);
        preview.src = URL.createObjectURL(file);
        preview.hidden = false;
      }
    }
    if (!this.controller.signal.aborted) draft.focus();
  }

  private busy(active: boolean) {
    for (const id of ['attach', 'removeFile', 'emoji', 'send']) button(id).disabled = active;
    draft.disabled = active;
    pending.setAttribute('aria-busy', String(active));
    label(button('send'), active ? 'Uploading…' : 'Send message');
  }

  send(body: string) {
    if (!this.selected) return false;
    if (!draft.disabled) void this.upload(this.selected, body);
    return true;
  }

  private async upload(file: File, body: string) {
    const data = new FormData();
    data.append('body', body);
    data.append('file', file);
    this.busy(true);
    try {
      const response = await fetch(endpoint, { ...this.request, method: 'POST', body: data });
      if (this.controller.signal.aborted) return;
      if (!response.ok) throw new Error();
      draft.value = '';
      this.select();
    } catch {
      if (!this.controller.signal.aborted) notice('Could not send this file. Please try again.');
    } finally {
      if (!this.controller.signal.aborted) {
        this.busy(false);
        draft.focus();
      }
    }
  }

  private async fetchFile(id: string) {
    const response = await fetch(endpoint + '/' + id, this.request);
    if (!response.ok) throw new Error();
    return response.blob();
  }

  private async loadImage(image: HTMLImageElement) {
    try {
      const blob = await this.fetchFile(image.dataset.id!);
      if (!image.isConnected) return;
      const url = URL.createObjectURL(blob.slice(0, blob.size, image.dataset.type));
      image.onload = () => {
        URL.revokeObjectURL(url);
        const bottom = history.scrollHeight - history.scrollTop - history.clientHeight < 4;
        image.classList.remove('loading');
        if (bottom) history.scrollTop = history.scrollHeight;
      };
      image.onerror = () => {
        URL.revokeObjectURL(url);
        image.remove();
      };
      image.src = url;
    } catch {
      image.remove();
    }
  }

  render(id: number, file: Attachment) {
    const container = document.createElement('div');
    if (file.image) {
      const image = document.createElement('img');
      image.className = 'picture loading';
      image.alt = file.name;
      image.dataset.id = String(id);
      image.dataset.type = file.image;
      container.append(image);
      this.images.observe(image);
    }
    const download = document.createElement('button');
    download.className = 'download';
    label(download, 'Download ' + file.name);
    const name = document.createElement('span');
    name.textContent = file.name;
    download.append(icon('Download'), name, size(file.size));
    download.onclick = async () => {
      download.disabled = true;
      try {
        const blob = await this.fetchFile(String(id));
        if (!download.isConnected) return;
        const link = document.createElement('a');
        link.href = URL.createObjectURL(blob);
        link.download = file.name;
        link.click();
        window.setTimeout(() => URL.revokeObjectURL(link.href), 30000);
      } catch {
        if (download.isConnected) notice('Could not download this file. Please try again.');
      } finally {
        download.disabled = false;
      }
    };
    container.append(download);
    return container;
  }

  close() {
    this.controller.abort();
    this.images.disconnect();
    this.select();
    this.busy(false);
    picker.onchange = null;
    button('attach').onclick = null;
    button('removeFile').onclick = null;
  }
}
