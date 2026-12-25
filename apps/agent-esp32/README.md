# OnePing agent for ESP32 (WT32-ETH01, ESP32-P4-Function-EV-Board)

Firmware that does the Windows agent's job on a small board: it pings the site's devices and reports
to the OnePing API. One board per site, instead of a PC.

## What it does

- LAN cable first. A saved WiFi network is used only while the cable has no network.
- Same DOWN / UNSTABLE / UP rules, heartbeats and network scan as the Windows agent.
- Keeps up to 4,000 events on flash while the internet is down, and sends them later.
- Its own web page: first setup, live device list, backup WiFi, firmware upload.

Differences from the Windows agent:

- At most 250 devices; IPv6 addresses stay "unknown".
- A network scan finds IP, MAC, ping time and open ports, but no host names, and at most 400 hosts.
- Updates have no popup: Force update on the dashboard installs them (see Update).

## Install PlatformIO (once)

Already set up on the build PC in `~/.platformio/penv`. The commands below are PowerShell, run in
`apps/agent-esp32`.

## Flash the WT32-ETH01 (first time)

The WT32-ETH01 has no USB port. Use a USB-serial adapter set to **3.3 V logic**:

| Adapter | Board                                                                |
| ------- | -------------------------------------------------------------------- |
| TX      | RX0                                                                  |
| RX      | TX0                                                                  |
| GND     | GND                                                                  |
| 5V      | 5V (or power the board separately; never connect 5V and 3V3 at once) |

1. Connect **IO0 to GND**, then power the board on. It is now in flash mode.
2. Run `~\.platformio\penv\Scripts\pio.exe run -t upload`
3. Remove the IO0 wire and power the board off and on.

To watch its log: `~\.platformio\penv\Scripts\pio.exe device monitor`

## Flash the ESP32-P4-Function-EV-Board (first time)

No wiring needed. Use a USB data cable and turn the board's power switch on.

| Board                     | USB port to use | Build         |
| ------------------------- | --------------- | ------------- |
| v1.4 and older            | USB-to-UART     | `esp32-p4-v1` |
| v1.52, chip revision v1.x | USB Serial/JTAG | `esp32-p4-v1` |
| Chip revision v3.x        | USB Serial/JTAG | `esp32-p4`    |

1. Run `~\.platformio\penv\Scripts\pio.exe run -e esp32-p4 -t upload` (or `-e esp32-p4-v1`), from PowerShell:
   the P4 tools do not install from Git Bash. The upload prints the chip revision and refuses the wrong build.
2. If it cannot connect: hold **BOOT**, press **RST**, release **BOOT**, and upload again.

The first build downloads the tools (all boards use [pioarduino](https://github.com/pioarduino/platform-espressif32)).
Run one build at a time: they share `.pio/build`.
WiFi goes through the board's ESP32-C6 and needs the firmware that Espressif puts on it.

### Touchscreen (7-inch, 1024x600)

`SCREEN_PANEL` in `src/board.h` chooses the panel. The panels cannot be told apart by software (the ID reads as zeros):

| SCREEN_PANEL | Panel                                                                  |
| ------------ | ---------------------------------------------------------------------- |
| 0            | EK79007: Espressif's ESP32-P4-Function-EV-Board kit                    |
| 1            | JD9165, first version (Guition JC1060P470); not tried on a real panel  |
| 2 (default)  | JD9165, version 2 (Guition JC1060P470 "V2"), light on GPIO23, no wires |

Light on but no picture, or washed-out colours with fine stripes, means the wrong panel is chosen.

#### Wires, Espressif's kit only

Besides the ribbon cable it needs wires from the screen board (J6) to the main board (J1). Unplug USB first.

| Screen board | Main board                |
| ------------ | ------------------------- |
| RST_LCD      | GPIO27                    |
| PWM          | GPIO26 (GPIO23 works too) |
| 5V           | 5V                        |
| GND          | GND                       |

The screen needs PWM and 5V to light up: with only the ribbon cable it stays black, although the log says
`screen: on, touch found`. Instead of the 5V and GND wires, a USB cable in the screen board's own socket works too. The font has Latin letters only: Khmer names show as boxes.

On the main screen, tap **UP**, **DOWN**, **UNSTABLE** or **UNKNOWN** to list only those devices; tap it again (or wait a minute) to see all.

Tap the screen twice to turn it off, and twice again to turn it on; monitoring goes on. **Settings** (bottom right) switches the double tap on or off, shows the address and password of the web page, and has **Disconnect**: the board forgets its site and shows a new QR code. OnePing is not told, so the site goes offline and alerts as usual; Disconnect on the dashboard does not alert.

## Connect it to a site: board with a screen

1. Plug in the LAN cable. The screen shows a QR code and an ID code such as `ABCD-2345`.
2. Scan the QR code with a phone, or open the dashboard → Sites → **Connect a board** and enter the ID code or scan there.
3. Choose the site and tap **Connect**. The board starts within half a minute.

A code works once and is replaced after 10 minutes. The board makes a password for its own web page: tap **Settings** on the screen to see it.

## Connect it to a site: board without a screen

1. Plug in the LAN cable and open `http://oneping-esp32-xxxx.local` (the name and IP are in the log
   and in the router's DHCP list). Without a cable, the board opens its own WiFi with that name after
   30 seconds; join it and open `http://192.168.4.1`.
2. Enter the site's install key (dashboard → site → Install), and choose a password for the page.
   Do this on a network you trust: until a password is set, the page is open.
3. The site shows the board's name and version (`0.1.12-esp32`) within a minute.

Forgot the page password: connect **IO14** (ESP32-P4 board: **GPIO20**) **to GND** for 5 seconds while powering on. That erases all
settings; then connect the board again with the install key.

## Update

From the dashboard (boards with 0.1.12 or newer):

1. Raise `AGENT_VERSION` in `src/version.h`.
2. `node apps/agent-esp32/scripts/release.mjs --notes "What changed"` builds all boards and stages the images and
   `firmware.json` in the dashboard's `public/downloads/`, plus `…-new-board.bin` (full image for USB, address 0x0) for the Install tab. They go live with the next deploy.
3. Dashboard → Versions → **Force update** on the site.

The board downloads the image for its own `UPDATE_BOARD` (`src/board.h`: chip revision + panel), checks size and SHA-256,
and restarts. If the new firmware cannot reach OnePing within 10 minutes, or crashes before it did, the board goes back
to the old one. An image that failed 3 times is not tried again.

By hand (older boards need this once):

`pio run -e <build>` writes `.pio/build/<build>/firmware.bin` (`wt32-eth01`, `esp32-p4` or `esp32-p4-v1`). Upload it on the board's page → Firmware. If the
new firmware does not get onto the network before it restarts, the board goes back to the old one.

## Develop

- `lib/core`: logic without hardware (rules, ranges, request bodies). Test it on the PC with
  `pio test -e native`; this needs g++ on PATH, for example
  `~/.platformio/packages/toolchain-gccmingw32/bin`. `monitor.cpp` is a port of `Rules` in the Windows
  agent's `pinger.rs`: change both together.
- `src/logo.h` is made from `assets/brand/oneping-mark.png` by `tools/gen_logo.py`.
- `src/dev_capture.h` (ignored by git, development only): when it exists, `GET /screen.raw` returns the screen's picture
  without a login, and it may define `DEV_API_URL`, the API that gives the QR code. Delete it for real firmware.
- `src`: `screen` (panel, touch), `ui` (what it shows), `setup` (first setup), `agent` (devices + ping loop), `sync` (API), `icmp`, `scanner`, `event_queue`, `net`, `web` + `page.h`.
- `src/roots.h` holds the trusted root certificates; regenerate it with `tools/gen_roots.py`.
- The version in `src/version.h` is `<Windows version it matches>-esp32`. The dashboard enables
  features by the number, and the API never offers the Windows installer to `-esp32`.
- The token and passwords are stored unencrypted on the board's flash and are never logged.
