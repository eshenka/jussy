# Jussy

Jussy hosts named video rooms without a participant cap. A Rust process serves the TypeScript app, checks passwords, relays WebRTC signaling and saves chat to SQLite. Each pair of participants tries to send media directly using STUN for address discovery. Coturn relays media over TURN when a direct connection fails. Larger calls use more client bandwidth and may need more relay bandwidth. The server does not record meetings.

## Start and add accounts

Run these commands from this directory with Docker Compose v2.

```sh
docker compose up -d --build
docker compose exec jussy add-user alice
```

Choose a password at the hidden prompt. Repeat the second command with each person's username. The script refuses duplicates. There are no default users, browser registration or account creation endpoints. Passwords are hashed with Argon2id.

Open [localhost:8080](http://localhost:8080). Enter your username and password. Type a room name to join or create it, or leave the name blank and choose **Start meeting** to generate one. Copy the room link from the browser address bar, such as `https://meet.example.org/studio`. Opening that link fills in the name. Each participant still signs in.

**Recent rooms** shows the last five rooms visited successfully under the entered username in this browser. Select a shortcut to fill in the room, or to join immediately if you already entered your password. The × removes a shortcut without deleting the room. The browser stores these names and the last username locally, so anyone using the same browser profile can see them. Jussy does not save passwords in browser storage.

Room names are case-sensitive. Any account on this instance can create a room or join a known room and read its history. There are no separate room passwords.

## Deploy on a server

Use Docker Engine 25 or newer with a current Docker Compose plugin for the [Coturn health check](https://docs.docker.com/reference/dockerfile/#healthcheck). Point a DNS A record such as `meet.example.org` directly at the server’s public IPv4 address. Allow these inbound ports in the host and cloud firewalls. If the server is behind a router, forward the same ports to it.

| Port | Protocol | Purpose |
| --- | --- | --- |
| 80, 443 | TCP | Caddy certificates, HTTPS and WebSocket signaling |
| 3478 | UDP | STUN and TURN |
| 3478 | TCP | TURN when UDP is blocked |

In the project directory, create or update `.env` with your hostname, without a scheme, port or path.

```dotenv
MEET_HOST=meet.example.org
TURN_BIND=0.0.0.0
```

```sh
docker compose --profile https up -d --build
docker compose exec jussy add-user alice
```

Choose a password, repeat the second command for each additional account and open `https://meet.example.org` using your hostname. Caddy handles certificates. Keep port 8080 private.

If you already have an HTTPS proxy, omit `--profile https` and forward requests to `127.0.0.1:8080` with WebSocket upgrades enabled for `/_/live`. If your meeting domain uses an HTTP proxy or CDN, also set `TURN_HOST` in `.env` to an unproxied hostname or IPv4 address for the same server.

### Media connections

Browsers can gather direct and relay candidates in parallel. [ICE](https://www.rfc-editor.org/rfc/rfc8445.html#section-5.1.2.2) normally prefers direct paths. Participants may learn each other’s public IP addresses. The bundled Coturn service handles both STUN and TURN. On fallback both participants must reach that service on 3478. Coturn only permits relay traffic between its own allocations, so no public relay port range is needed.

Coturn generates a shared secret in the `relay` volume on first start. The Rust service uses it to issue temporary TURN credentials after sign-in. These expire after 24 hours. Rejoin to refresh them.

If chat works but some calls fail, run `docker compose ps`, check that the STUN/TURN hostname resolves directly to the host and verify both 3478 bindings. Rerun the Compose start command after changing settings.

## In a room

- **Controls** appear in one row at the top when you move the pointer, tap or press Tab. They fade after a short pause. To leave, click the red phone and confirm with **Leave call** centered below the controls. Escape or a click elsewhere cancels.
- **Meeting sounds** play a rising pair of notes when someone joins, a falling pair when someone leaves and a short tone for incoming chat. Turn them off in Settings. The preference stays in this browser.
- **Avatars** come from [Blobatar](https://blobatar.dev/) and are generated locally from usernames. The same face appears in the preview, call and chat.
- **Mic and camera** start off. Preview either before joining. Turning a device off releases it. **Settings** lets you select inputs and change camera and screen resolution independently, including during a call. Defaults are 720p and Original respectively. Choices are saved in this browser. The source, browser and connection can limit the delivered resolution.
- **Active speakers** have an outline and microphone icon matching their Blobatar color, including when their camera is on. The indicator follows microphone levels independently of screen audio and your playback volume.
- **The meeting grid** keeps tiles the same size and centers each row as people join or leave. Large groups can scroll to additional rows.
- **Share screen** opens the browser picker. Available tabs, windows, screens and audio sources depend on the browser and OS. Select the audio checkbox in the picker to include sound where supported.
- **Screen viewing** fills the window and hides participants by default. Use **Show participants** for floating thumbnails. The expand button focuses a single stream and requests browser full screen. Chat stays available in either view.
- **Mute all sound** in the top row silences incoming voices, screen audio and meeting sounds for you. Click again to restore playback. Your microphone is independent.
- **The speaker icon** on a participant's tile opens independent local voice and screen audio sliders from 0% to 600%. **Mute participant** silences both in one click. Unmuting restores their previous levels. Web Audio amplifies the incoming signal before system volume is applied. It cannot bypass the system mute, hardware limits or OS volume cap. High gain may clip.
- **Room chat** floats over the meeting. Drag the left edge to resize it, or double-click the edge to restore the default. Your messages appear on the right and everyone else’s on the left. Click the smiley to add an emoji. Messages persist after everyone leaves. The latest 50 load first. Use **Load earlier messages** for older history.
- **Attachments** can be added with the paperclip. To share a copied image, paste it into chat with Ctrl+V or Cmd+V. Check the preview, add an optional caption and press Enter or Send. Chat displays common images inline. Click the filename to download the original. Each message supports one file up to 10 MB by default.
- **Links and code** support HTTP, HTTPS and www links, inline code in backticks and blocks in triple backticks. Click an inline snippet or the copy icon on a block to copy. Enter sends, Shift+Enter inserts a line break, and inside a block Enter adds a line. Ctrl+Enter or Cmd+Enter sends from inside a block.
- **Wparty** requests an empty session from wparty.net and opens it in a new tab. Everyone clicking in the same active call receives the same link. The server discards the link after the last person leaves. The external service may expire sessions independently. No room name, meeting credentials or messages are sent in the creation request.

## Storage and testing

The named `meetings` volume holds the SQLite database, including chat text and attachments. Anyone who joins the room can access its file history. Plan disk space and backups accordingly. Keep that volume across upgrades. `docker compose down` preserves it. Adding `--volumes` deletes data. When using the HTTPS profile, include `--profile https` before `down`.

Set `MAX_FILE_MB` in the project’s `.env` file to change the per-file limit in [compose.yaml](compose.yaml). Use a positive whole number. Each MB is 1,048,576 bytes. Reapply your Compose start command after changing it. The server sends the limit to clients when they join, and existing attachments remain available. If you use your own reverse proxy, allow a little extra request space for the caption and multipart headers.

Run `cargo test --locked` for database and authentication tests. Run `npm ci && npm run build` for strict TypeScript checking and bundling.

[The browser test](tests/meeting.mjs) uses installed Google Chrome and synthetic media. Run it against a separate local test instance with five disposable accounts named test1 through test5 sharing a test password. Set `TEST_PASSWORD` in the test shell and run `node tests/meeting.mjs`. Set `TEST_URL` to change the localhost address. If you changed the upload limit, set the same `MAX_FILE_MB` in the test shell. The default run checks for a direct connection on localhost. Use `TEST_TURN=1` to withhold direct candidates and check TURN fallback, or `TEST_TCP=1` to also restrict TURN to TCP. Add `TEST_WPARTY=1` to create a live empty session and compare both destinations without loading external content.
