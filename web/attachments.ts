import { $, button, icon, input, label, notice } from './ui';

export type Attachment = { name: string; size: number; image: string | null };
const picker = input('file');
const pending = $('#pending');
const preview = $<HTMLImageElement>('#pending img');
const draft = $<HTMLTextAreaElement>('#write textarea');
const history = $('#history');
const endpoint = '/_/attachments';
const viewer = $<HTMLDialogElement>('#imageViewer');
const enlarged = $<HTMLImageElement>('#imageViewer img');
viewer.onclick = () => viewer.close();
viewer.onclose = () => enlarged.removeAttribute('src');

function size(bytes: number) {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return Math.ceil(bytes / 1024) + ' KB';
  return Number((bytes / 1024 / 1024).toFixed(1)) + ' MB';
}

export class Attachments {
  private selected?: File;
  private controller = new AbortController();
  private request: RequestInit;
  private imageUrls = new Set<string>();
  private visible = new Map<HTMLImageElement, AbortController>();
  private images = new IntersectionObserver(
    (entries) => {
      for (const { target, isIntersecting } of entries) {
        const image = target as HTMLImageElement;
        this.visible.get(image)?.abort();
        this.visible.delete(image);
        if (!isIntersecting) continue;
        // Don't start transfers for images that merely pass through while scrolling.
        const controller = new AbortController();
        this.visible.set(image, controller);
        const timer = window.setTimeout(() => this.loadImage(image, controller.signal), 150);
        controller.signal.addEventListener('abort', () => window.clearTimeout(timer));
      }
    },
    { root: history },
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

  private async fetchFile(id: string, signal = this.controller.signal) {
    const response = await fetch(endpoint + '/' + id, { ...this.request, signal });
    if (!response.ok) throw new Error();
    return response.blob();
  }

  private async loadImage(image: HTMLImageElement, signal: AbortSignal) {
    try {
      const blob = await this.fetchFile(image.dataset.id!, signal);
      if (signal.aborted || !image.isConnected) return;
      this.images.unobserve(image);
      this.visible.delete(image);
      const url = URL.createObjectURL(blob.slice(0, blob.size, image.dataset.type));
      // Keep the loaded URL usable for the viewer until the room is closed.
      this.imageUrls.add(url);
      image.onload = () => {
        const before = image.offsetHeight;
        const above = image.getBoundingClientRect().bottom <= history.getBoundingClientRect().top;
        const bottom = history.scrollHeight - history.scrollTop - history.clientHeight < 4;
        image.classList.remove('loading');
        if (bottom) history.scrollTop = history.scrollHeight;
        else if (above) history.scrollTop += image.offsetHeight - before;
      };
      image.onerror = () => {
        URL.revokeObjectURL(url);
        this.imageUrls.delete(url);
        image.classList.remove('loading');
      };
      image.src = url;
    } catch {
      if (signal.aborted) return;
      this.visible.delete(image);
      image.classList.remove('loading');
      image.alt = 'Image unavailable';
    }
  }

  render(id: number, file: Attachment) {
    if (file.image) {
      const image = document.createElement('img');
      image.className = 'picture loading';
      image.alt = file.name;
      image.dataset.id = String(id);
      image.dataset.type = file.image;
      const open = document.createElement('button');
      open.type = 'button';
      open.className = 'open-picture';
      open.setAttribute('aria-label', 'View ' + file.name);
      open.setAttribute('aria-haspopup', 'dialog');
      open.onclick = () => {
        if (!image.naturalWidth) return;
        enlarged.src = image.src;
        enlarged.alt = image.alt;
        viewer.showModal();
      };
      open.append(image);
      this.images.observe(image);
      return open;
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
    return download;
  }

  close() {
    this.controller.abort();
    this.images.disconnect();
    this.imageUrls.forEach((url) => URL.revokeObjectURL(url));
    this.imageUrls.clear();
    this.visible.forEach((controller) => controller.abort());
    this.visible.clear();
    this.select();
    this.busy(false);
    picker.onchange = null;
    button('attach').onclick = null;
    button('removeFile').onclick = null;
  }
}
