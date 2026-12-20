# Jussy

Jussy hosts named video rooms without a participant cap. A Rust process serves the TypeScript app, checks passwords, relays WebRTC signaling and saves chat to SQLite. Each browser connects to every other participant, so larger calls use more bandwidth and processing power. The server does not record meetings.

## Start and add accounts

Run these commands from this directory with Docker Compose v2.

```sh
docker compose up -d --build
docker compose exec jussy add-user alice
```

Choose a password at the hidden prompt. Repeat the second command with each person's username. The script refuses duplicates. There are no default users, browser registration or account creation endpoints. Passwords are hashed with Argon2id.

Open [localhost:8080](http://localhost:8080). Enter your username and password. Type a room name to join or create it, or leave the name blank and choose **Start meeting** to generate one. Click the room name at the top to copy its link, such as `https://meet.example.org/studio`. Opening that link fills in the name. Each participant still signs in.

**Recent rooms** shows the last five rooms visited successfully under the entered username in this browser. Select a shortcut to fill in the room, or to join immediately if you already entered your password. The × removes a shortcut without deleting the room. The browser stores these names and the last username locally, so anyone using the same browser profile can see them. Jussy does not save passwords in browser storage.

Room names are case-sensitive. Any account on this instance can create a room or join a known room and read its history. There are no separate room passwords.

## Use from other devices

All service settings live in [compose.yaml](compose.yaml). By default only the host machine can reach the site. Use HTTPS for other devices.

1. Point a hostname you control at the host and make TCP ports 80 and 443 reachable.
2. In the optional `https` service, replace `meet.example.org` with that hostname. Set `PUBLIC_ORIGIN` to the full origin, for example `"https://meet.yourdomain.com"`, without a trailing slash.
3. Run `docker compose --profile https up -d --build`. Caddy handles certificates and proxying. Use the public HTTPS address for all participants, including the host.

If you already run an HTTPS proxy, leave the profile disabled, set `PUBLIC_ORIGIN` and forward the site to the local port with WebSocket upgrades enabled for `/_/live`.

The default ICE setting uses a public STUN server. Some networks block direct WebRTC connections. If chat works but audio and video fail between networks, add a TURN relay you control to `ICE_SERVERS`. Its value is a JSON list inside the YAML. For example, replace the existing entry with the following and supply your own server and credentials.

```yaml
      ICE_SERVERS: |
        [
          {"urls":"stun:stun.l.google.com:19302"},
          {"urls":"turns:turn.example.org:5349","username":"your-user","credential":"your-password"}
        ]
```

The app sends ICE settings to authenticated participants. Keep the configuration private. After editing Compose settings rerun the appropriate start command.

## In a room

- **Meeting sounds** play a rising pair of notes when someone joins, a falling pair when someone leaves and a short tone for incoming chat. Turn them off in Settings. The preference stays in this browser.
- **Avatars** come from [Blobatar](https://blobatar.dev/) and are generated locally from usernames. The same face appears in the preview, call and chat.
- **Mic and camera** start off. Preview either before joining. Device settings lets you select an input. Turning a device off releases it.
- **Active speakers** have an outline and microphone icon matching their Blobatar color, including when their camera is on. The indicator follows microphone levels independently of screen audio and your playback volume.
- **The meeting grid** keeps tiles the same size and centers each row as people join or leave. Large groups can scroll to additional rows.
- **Share screen** opens the browser picker. Available tabs, windows, screens and audio sources depend on the browser and OS. Select the audio checkbox in the picker to include sound where supported.
- **Speaker icon** on a participant's tile opens independent local voice and screen audio sliders from 0% to 600%. Web Audio amplifies the incoming signal before system volume is applied. It cannot bypass the system mute, hardware limits or OS volume cap. High gain may clip.
- **Room chat** saves messages even after everyone leaves. Enter sends and Shift+Enter inserts a line break. The latest 50 messages load first. Use **Load earlier messages** for older history.
- **Wparty** requests an empty session from wparty.net and opens it in a new tab. Everyone clicking in the same active call receives the same link. The server discards the link after the last person leaves. The external service may expire sessions independently. No room name, meeting credentials or messages are sent in the creation request.

## Storage and testing

The named `meetings` volume holds the SQLite database, including chat text. Keep that volume across upgrades. `docker compose down` preserves it. Adding `--volumes` deletes data. When using the HTTPS profile, include `--profile https` before `down`.

Run `cargo test --locked` for database and authentication tests. Run `npm ci && npm run build` for strict TypeScript checking and bundling.

[The browser test](tests/meeting.mjs) uses installed Google Chrome and synthetic media. Run it against a separate local test instance with five disposable accounts named test1 through test5 sharing a test password. Set `TEST_PASSWORD` in the test shell and run `node tests/meeting.mjs`. Set `TEST_URL` to change the localhost address. Add `TEST_WPARTY=1` to create a live empty session and compare both destinations without loading external content.
