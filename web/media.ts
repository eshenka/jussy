import {
  $,
  avatar,
  button,
  expand,
  icon,
  label,
  notice,
  input,
  preference,
  storePreference,
} from './ui';
import { fullScreen, updateStage } from './meeting';

export type Media = { mic: boolean; camera: boolean; screen: boolean };
export type Participant = { id: number; user: string; media: Media };
type Slot = keyof Media;
type Signal = { description?: RTCSessionDescriptionInit; candidate?: RTCIceCandidateInit };
type Send = (event: object) => void;

const local: Partial<Record<Slot, MediaStream>> = {};
const slots: Slot[] = ['mic', 'camera', 'screen'];
const devices = { mic: 'audioinput', camera: 'videoinput' } as const;
const selected = (slot: 'mic' | 'camera') => $<HTMLSelectElement>('#' + devices[slot]);
const tracks = () => [
  local.mic?.getAudioTracks()[0],
  local.camera?.getVideoTracks()[0],
  local.screen?.getAudioTracks()[0],
  local.screen?.getVideoTracks()[0],
];
export const media = (): Media => ({ mic: !!local.mic, camera: !!local.camera, screen: !!local.screen });
let generation = 0;
let audio: AudioContext;
let master: GainNode;
let call: Call | undefined;

export function enableAudio() {
  if (!audio) {
    audio = new AudioContext();
    master = new GainNode(audio);
    master.connect(audio.destination);
  }
  void audio.resume();
}

function muteAll(muted: boolean) {
  master.gain.value = muted ? 0 : 1;
  const btn = button('muteAll');
  btn.replaceChildren(icon(muted ? 'VolumeX' : 'Volume2'));
  label(btn, muted ? 'Unmute all sound' : 'Mute all sound');
  btn.classList.toggle('on', muted);
}
button('muteAll').onclick = () => muteAll(master.gain.value !== 0);

const sounds = input('sounds');
sounds.checked = preference('sounds') !== 'off';
sounds.onchange = () => storePreference('sounds', sounds.checked ? 'on' : 'off');

export function chime(event: 'enter' | 'leave' | 'chat') {
  if (!sounds.checked) return;
  const notes = { enter: [523, 784], leave: [659, 440], chat: [988] };
  notes[event].forEach((frequency, i) => {
    const start = audio.currentTime + i * 0.095;
    const end = start + (event === 'chat' ? 0.14 : 0.22);
    const tone = audio.createOscillator();
    const envelope = audio.createGain();
    tone.frequency.value = frequency;
    envelope.gain.setValueAtTime(0, start);
    envelope.gain.linearRampToValueAtTime(0.105, start + 0.009);
    envelope.gain.exponentialRampToValueAtTime(0.0001, end);
    tone.connect(envelope).connect(master);
    tone.start(start);
    tone.stop(end);
  });
}

function controls() {
  const names = { mic: 'microphone', camera: 'camera', screen: 'screen' };
  for (const slot of slots) {
    const active = !!local[slot];
    const btn = button(slot === 'screen' ? 'share' : slot);
    const image =
      slot === 'mic'
        ? active
          ? 'Mic'
          : 'MicOff'
        : slot === 'camera'
          ? active
            ? 'Video'
            : 'VideoOff'
          : active
            ? 'MonitorOff'
            : 'MonitorUp';
    btn.replaceChildren(icon(image));
    const action =
      slot === 'mic'
        ? active
          ? 'Mute'
          : 'Unmute'
        : slot === 'screen'
          ? active
            ? 'Stop sharing'
            : 'Share'
          : active
            ? 'Disable'
            : 'Enable';
    label(btn, action + ' ' + names[slot]);
    btn.classList.toggle('on', active);
    btn.setAttribute('aria-pressed', String(active));
  }
  $('#preview .avatar').hidden = !!local.camera;
  $<HTMLVideoElement>('#preview video').srcObject = call ? null : (local.camera ?? null);
}

function stop(slot: Slot) {
  local[slot]?.getTracks().forEach((t) => t.stop());
  delete local[slot];
}

type VideoSlot = 'camera' | 'screen';
function quality(slot: VideoSlot): MediaTrackConstraints {
  const height = Number($<HTMLSelectElement>('#' + slot + 'Quality').value);
  if (!height) return {};
  const width = Math.round((height * 16) / 9);
  return slot === 'screen'
    ? { width: { max: width }, height: { max: height } }
    : { width: { ideal: width, max: width }, height: { ideal: height, max: height } };
}
for (const slot of ['camera', 'screen'] as const) {
  const select = $<HTMLSelectElement>('#' + slot + 'Quality');
  const previous = preference(select.id);
  if (Array.from(select.options).some((option) => option.value === previous)) select.value = previous;
  let saved = select.value;
  select.onchange = async () => {
    const track = local[slot]?.getVideoTracks()[0];
    select.disabled = true;
    try {
      if (track) await track.applyConstraints(quality(slot));
      saved = select.value;
      storePreference(select.id, saved);
      $('#preferences p').textContent = '';
    } catch {
      select.value = saved;
      $('#preferences p').textContent = 'This source does not support that resolution.';
    } finally {
      select.disabled = false;
    }
  };
}

async function toggle(slot: Slot, switchDevice = false) {
  const btn = button(slot === 'screen' ? 'share' : slot);
  btn.disabled = true;
  const version = generation;
  try {
    if (local[slot] && !switchDevice) stop(slot);
    else {
      if (!navigator.mediaDevices) throw new Error();
      const stream =
        slot === 'screen'
          ? await navigator.mediaDevices.getDisplayMedia({ video: quality('screen'), audio: true })
          : await navigator.mediaDevices.getUserMedia({
              [slot === 'camera' ? 'video' : 'audio']: {
                deviceId: selected(slot).value ? { exact: selected(slot).value } : undefined,
                ...(slot === 'camera' ? quality('camera') : {}),
              },
            });
      if (version !== generation) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      stop(slot);
      local[slot] = stream;
      const main = slot === 'mic' ? stream.getAudioTracks()[0] : stream.getVideoTracks()[0];
      main.onended = () => {
        if (local[slot] === stream) void toggle(slot);
      };
    }
    controls();
    call?.update();
  } catch {
    const reason = !window.isSecureContext
      ? 'Use HTTPS or localhost to access media.'
      : slot === 'screen'
        ? 'Screen sharing was canceled or is unavailable.'
        : 'Check your device and browser permissions.';
    const dialog = $<HTMLDialogElement>('#preferences');
    if (dialog.open) dialog.querySelector('p')!.textContent = reason;
    else notice(reason);
  } finally {
    btn.disabled = false;
  }
}

button('mic').onclick = () => toggle('mic');
button('camera').onclick = () => toggle('camera');
button('share').onclick = () => toggle('screen');
button('expand').onclick = () => expand($('#preview'));
button('settings').onclick = async () => {
  const dialog = $<HTMLDialogElement>('#preferences');
  dialog.showModal();
  const available = (await navigator.mediaDevices?.enumerateDevices().catch(() => [])) ?? [];
  for (const slot of ['mic', 'camera'] as const) {
    const select = selected(slot);
    const current = select.value;
    select.replaceChildren(new Option('System default', ''));
    for (const item of available.filter(
      (d) => d.kind === devices[slot] && d.deviceId && d.deviceId !== 'default',
    )) {
      select.add(new Option(item.label || 'Device ' + select.length, item.deviceId));
    }
    select.value = current;
    if (select.selectedIndex < 0) select.selectedIndex = 0;
    select.onchange = () => {
      if (local[slot]) void toggle(slot, true);
    };
  }
  dialog.querySelector('p')!.textContent = !window.isSecureContext
    ? 'Media access requires HTTPS or localhost.'
    : available.some((d) => !d.label)
      ? 'Enable your microphone or camera to see device names.'
      : '';
};
controls();

// Both the full stage and the floating strip use the same centered grid.
function layoutTiles(grid: HTMLElement) {
  const count = grid.childElementCount;
  if (grid.id === 'people' && count) grid.style.setProperty('--strip-height', count * 136 - 6 + 'px');
  const width = grid.clientWidth;
  const height = grid.clientHeight;
  if (!count || !width || !height) return;

  const gap = parseFloat(getComputedStyle(grid).columnGap);
  const aspect = grid.id === 'screens' ? 16 / 9 : width < height ? 1.08 : 1.3;
  const maxColumns = Math.max(1, Math.floor((width + gap) / (140 + gap)));
  let columns = 1;
  let best = -Infinity;
  for (let n = 1; n <= Math.min(count, maxColumns); n++) {
    const rows = Math.ceil(count / n);
    const size = Math.min((width + gap) / n - gap, ((height + gap) / rows - gap) * aspect);
    if (size > best) {
      columns = n;
      best = size;
    }
  }

  // Two tracks per tile let a shorter row start half a tile further in.
  grid.style.gridTemplateColumns = `repeat(${columns * 2}, minmax(0, 1fr))`;
  const rows = Math.ceil(count / columns);
  let index = 0;
  for (let row = 1; row <= rows; row++) {
    const end = Math.round((row * count) / rows);
    let start = 1 + columns - (end - index);
    while (index < end) {
      const tile = grid.children[index++] as HTMLElement;
      tile.style.gridArea = `${row} / ${start} / span 1 / span 2`;
      start += 2;
    }
  }
}

for (const grid of [$('#people'), $('#screens')]) {
  const update = () => layoutTiles(grid);
  new ResizeObserver(update).observe(grid);
  new MutationObserver(update).observe(grid, { childList: true });
}

class Tile {
  el = document.createElement('section');
  video = document.createElement('video');
  action = document.createElement('button');
  tag = document.createElement('div');
  constructor(
    public user: string,
    screen: boolean,
    self: boolean,
  ) {
    this.el.className = 'tile' + (screen ? ' screen' : self ? ' local' : '');
    this.video.autoplay = this.video.playsInline = this.video.muted = true;
    if (!screen) {
      const face = document.createElement('img');
      face.className = 'avatar';
      face.alt = '';
      const blob = avatar(user);
      face.src = blob.src;
      this.el.style.setProperty('--speaker', blob.color);
      this.el.append(face);
    }
    this.tag.className = 'tag';
    this.el.append(this.video, this.tag);
    const maximize = document.createElement('button');
    maximize.className = 'expand';
    maximize.append(icon('Maximize'));
    label(maximize, 'Full screen');
    maximize.onclick = () => fullScreen(this.el);
    this.el.append(maximize);
    if (!screen && !self) {
      this.el.append(this.action);
      this.action.className = 'volume';
      this.action.append(icon('Volume2'));
      label(this.action, 'Adjust volume for ' + user);
    }
    $(screen ? '#screens' : '#people').append(this.el);
  }
  show(stream: MediaStream | null, muted = false, screen = false) {
    if (this.video.srcObject !== stream) this.video.srcObject = stream;
    this.video.hidden = !stream;
    const text = document.createElement('span');
    text.textContent =
      this.user + (this.el.classList.contains('local') ? ' (you)' : '') + (screen ? ' · Screen' : '');
    this.tag.replaceChildren(icon(muted ? 'MicOff' : 'Mic'), text);
    if (screen) this.tag.replaceChildren(text);
  }
  remove() {
    this.video.srcObject = null;
    this.el.remove();
  }
}

class Display {
  person: Tile;
  screen?: Tile;
  private meter?: { stream: MediaStream; stop: () => void };
  constructor(
    public name: string,
    public self = false,
  ) {
    this.person = new Tile(name, false, self);
  }
  private monitorMic(stream?: MediaStream) {
    if (this.meter?.stream === stream) return;
    this.meter?.stop();
    this.meter = undefined;
    if (!stream) return;

    // Measure the microphone before playback gain, without playing the local mic.
    const source = audio.createMediaStreamSource(stream);
    const analyser = audio.createAnalyser();
    analyser.fftSize = 2048;
    source.connect(analyser);
    const samples = new Float32Array(analyser.fftSize);
    const tile = this.person.el;
    let activeUntil = 0;
    const timer = window.setInterval(() => {
      analyser.getFloatTimeDomainData(samples);
      let energy = 0;
      for (const sample of samples) energy += sample * sample;
      const rms = Math.sqrt(energy / samples.length);
      const now = performance.now();
      // Hold across short pauses between syllables.
      if (rms > 0.012) activeUntil = now + 320;
      tile.classList.toggle('speaking', now < activeUntil);
    }, 50);
    this.meter = {
      stream,
      stop() {
        window.clearInterval(timer);
        source.disconnect();
        tile.classList.remove('speaking');
      },
    };
  }
  render(state: Media, mic?: MediaStream, camera?: MediaStream, screen?: MediaStream) {
    if (!this.person.el.isConnected) return;
    this.monitorMic(state.mic ? mic : undefined);
    this.person.show(state.camera && camera ? camera : null, !state.mic);
    if (state.screen) {
      this.screen ??= new Tile(this.name, true, false);
      this.screen.show(screen ?? null, false, true);
    } else {
      this.screen?.remove();
      this.screen = undefined;
    }
    updateStage();
  }
  close() {
    this.monitorMic();
    this.person.remove();
    this.screen?.remove();
    updateStage();
  }
}

class Sound {
  gain = audio.createGain();
  source: MediaStreamAudioSourceNode;
  sink = new Audio();
  constructor(stream: MediaStream) {
    // A muted element keeps remote audio flowing in Chromium. Only the gain node is audible.
    this.sink.muted = this.sink.autoplay = true;
    this.sink.srcObject = stream;
    this.source = audio.createMediaStreamSource(stream);
    this.source.connect(this.gain).connect(master);
  }
  close() {
    this.sink.srcObject = null;
    this.source.disconnect();
    this.gain.disconnect();
  }
}

class Peer {
  pc: RTCPeerConnection;
  display: Display;
  channels: RTCRtpTransceiver[] = [];
  streams: MediaStream[] = [];
  sounds: Sound[] = [];
  levels = [100, 100];
  previousLevels = [100, 100];
  pending = Promise.resolve();
  constructor(
    public person: Participant,
    ice: RTCIceServer[],
    public send: Send,
    offer: boolean,
  ) {
    this.display = new Display(person.user);
    this.display.person.action.onclick = () => this.volume();
    // Let ICE prefer direct connections and use TURN when direct checks fail.
    const pc = (this.pc = new RTCPeerConnection({ iceServers: ice }));
    pc.onicecandidate = ({ candidate }) => {
      if (candidate) this.signal({ candidate });
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed')
        notice('Could not connect media with ' + person.user + '. Check your network or TURN settings.');
    };
    this.render();
    // Only the existing participant offers. Four permanent sendrecv slots allow
    // either side to start sharing later without renegotiating the connection.
    if (offer)
      this.enqueue(async () => {
        for (const kind of ['audio', 'video', 'audio', 'video']) pc.addTransceiver(kind);
        await this.attach();
        await pc.setLocalDescription(await pc.createOffer());
        this.signal({ description: pc.localDescription! });
      });
  }
  enqueue(work: () => Promise<void>) {
    this.pending = this.pending
      .then(async () => {
        if (this.pc.signalingState !== 'closed') await work();
      })
      .catch(() => {
        if (this.pc.signalingState !== 'closed')
          notice('Unable to set up media with ' + this.person.user + '.');
      });
  }
  signal(data: Signal) {
    this.send({ type: 'signal', to: this.person.id, data });
  }
  receive({ description, candidate }: Signal) {
    this.enqueue(async () => {
      if (description) {
        await this.pc.setRemoteDescription(description);
        if (description.type === 'offer') {
          await this.attach();
          await this.pc.setLocalDescription(await this.pc.createAnswer());
          this.signal({ description: this.pc.localDescription! });
        }
      } else if (candidate) await this.pc.addIceCandidate(candidate);
    });
  }
  async attach() {
    this.channels = this.pc.getTransceivers();
    this.streams = this.channels.map((channel) => {
      channel.direction = 'sendrecv';
      return new MediaStream([channel.receiver.track]);
    });
    this.sounds = [0, 2].map((i, n) => {
      const sound = new Sound(this.streams[i]);
      sound.gain.gain.value = this.levels[n] / 100;
      return sound;
    });
    await this.replace();
    this.render();
  }
  async replace() {
    const current = tracks();
    await Promise.all(this.channels.map(({ sender }, i) => sender.replaceTrack(current[i] ?? null)));
  }
  render() {
    this.display.render(this.person.media, this.streams[0], this.streams[1], this.streams[3]);
  }
  volume() {
    const dialog = $<HTMLDialogElement>('#volume');
    dialog.querySelector('h2')!.textContent = this.person.user + ' · Volume';
    const mute = button('mutePerson');
    const sliders = dialog.querySelectorAll('input');
    const muted = () => this.levels.every((level) => level === 0);
    const update = () => {
      sliders.forEach((slider, i) => {
        slider.value = String(this.levels[i]);
        slider.parentElement!.querySelector('output')!.value = slider.value + '%';
        this.sounds[i]?.gain.gain.setTargetAtTime(this.levels[i] / 100, audio.currentTime, 0.012);
      });
      const speaker = muted() ? 'VolumeX' : 'Volume2';
      this.display.person.action.replaceChildren(icon(speaker));
      mute.replaceChildren(icon(speaker), muted() ? 'Unmute participant' : 'Mute participant');
    };
    mute.onclick = () => {
      enableAudio();
      if (muted()) this.levels = [...this.previousLevels];
      else {
        this.previousLevels = this.levels;
        this.levels = [0, 0];
      }
      update();
    };
    sliders.forEach((slider, i) => {
      slider.oninput = () => {
        enableAudio();
        this.levels[i] = slider.valueAsNumber;
        update();
      };
    });
    update();
    dialog.showModal();
  }
  close() {
    this.pc.close();
    this.sounds.forEach((s) => s.close());
    this.display.close();
  }
}

export class Call {
  peers = new Map<number, Peer>();
  self: Display;
  constructor(
    public ice: RTCIceServer[],
    public send: Send,
    people: Participant[],
    username: string,
  ) {
    this.self = new Display(username, true);
    call = this;
    controls();
    this.self.render(media(), local.mic, local.camera);
    people.forEach((p) => this.add(p, false));
    $('nav').prepend($('#devices'));
  }
  add(person: Participant, offer = true) {
    this.peers.set(person.id, new Peer(person, this.ice, this.send, offer));
  }
  remove(id: number) {
    this.peers.get(id)?.close();
    this.peers.delete(id);
  }
  update() {
    this.self.render(media(), local.mic, local.camera, local.screen);
    this.send({ type: 'media', media: media() });
    this.peers.forEach((p) => p.enqueue(() => p.replace()));
  }
  close() {
    generation++;
    muteAll(false);
    call = undefined;
    this.peers.forEach((p) => p.close());
    this.self.close();
    slots.forEach(stop);
    $('#preview').append($('#devices'));
    controls();
  }
}
