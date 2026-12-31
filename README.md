# GOOGOLBONK

A classic 1995-styled cooperative multiplayer incremental bonker powered by direct **WebRTC DataChannels** (`ordered: false, maxRetransmits: 0`), P2P rollback remote play, and hardware Gamepad API drop-in.

## Quick Start

### Option A: GitHub Pages (Static — Zero Server Setup)
Enable **Settings -> Pages -> Source: GitHub Actions** on your fork/repo; [.github/workflows/pages.yml](.github/workflows/pages.yml) deploys `public/` automatically.
When hosted statically (e.g., on GitHub Pages over HTTPS), GoogolBonk automatically generates QR codes client-side and uses zero-setup **PeerJS** cloud signaling (`0.peerjs.com`) for the initial WebRTC handshake — after which phone inputs and Remote Play snapshots still travel directly peer-to-peer over your local Wi-Fi/LAN.

### Option B: Local LAN Server (100% Offline)
```bash
npm install
npm start
```

Open **http://localhost:3000** on your computer (append `?mode=peerjs` to test static PeerJS mode locally).

Optional environment variables:
- `PORT` (default `3000`) / `HTTPS_PORT` (default `3443`)
- `QR_IP` — override the preferred LAN IP shown first in **Network Options**
- `SITE_HOST` — optional public host/domain for the QR link while keeping a local LAN `?host=` target

## Connecting Players

- **Phones on LAN:** Scan the QR code in **QR Connect** (hover over the QR code for the URL tooltip; configure LAN adapter, optional Site Host, or HTTPS in **Game -> Network Options...**). Unlimited simultaneous players.
- **P2P Remote Play:** Open **Remote Play** to invite friends via Room Link or zero-port-forward copy-paste Offer/Answer codes, with binary frame snapshots and 60 Hz client-side prediction + rollback.
- **Hardware Gamepads:** Press any button on a connected gamepad to join (Left Stick moves, A launches, LB / RB cycles color).
- **Desktop Mouse / Keyboard:** Click **Mouse Paddle** or press `M`.

## Features

- **500-Pattern Fixed Cycle:** Boards cycle continuously through 500 distinct grid patterns with no pausing and no lives — dropping all real balls resets temporary run buffs to your purchased defaults while preserving shared points and upgrades.
- **Live Phone Upgrades:** After launching, the phone's `LAUNCH` button turns into `UPGRADES` (grayed out until the team can afford an upgrade, then lit up). Opening Upgrades on your phone shows an animated `...` busy indicator on your paddle in real time across `Core`, `Powerups`, mutually independent `Wide` trees (`Max Tree` / `Min Tree`), `Econ`, and unlockable `Shadow` balls.
- **Powerups:** Multi-ball, Wide (with 80% total-width redistribution and respawn), Lava, Ice (growing frost cloud + shatter), Boomerang (offscreen return indicator), bullet-hell charged Lasers, and damageable Wall.
- **Retro Desktop Shell:** Draggable windows with dynamic Z-ordering, double-click desktop icons, uniform taskbar tabs with app icons, Start menu with `Enter Full Screen` / `Exit Full Screen`, and tray Volume Control.

## Licenses & Attribution

- **Project code:** Licensed under the [MIT License](LICENSE).
- **UI Bitmap Fonts (`public/fonts/wine-sserife-8pt*.ttf`):** Compiled from the Wine Project's clean-room `ms_sans_serif.sfd` (`public/fonts/src/ms_sans_serif.sfd`, Copyright (C) 2004 Huw D M Davies, Dmitry Timoshkov) via `npm run build:font` and licensed under **LGPL-2.1-or-later** ([public/fonts/LICENSE-LGPL-2.1.txt](public/fonts/LICENSE-LGPL-2.1.txt)).
- **Bundled Frontend Vendors (`public/js/vendor/`):** `peerjs` (MIT, [LICENSE-peerjs.txt](public/js/vendor/LICENSE-peerjs.txt)), `qrcode-generator` (MIT).
- **Local Server Dependencies:** `ws` (MIT), `qrcode` (MIT), `selfsigned` (MIT).
