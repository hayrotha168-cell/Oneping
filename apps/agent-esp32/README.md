# OnePing agent for ESP32 (WT32-ETH01)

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
- Updates are not offered from the dashboard: upload `firmware.bin` on the board's page.

## Install PlatformIO (once)

Already set up on the build PC in `~/.platformio/penv`. The commands below are PowerShell, run in
`apps/agent-esp32`.

## Flash the board (first time)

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

## Connect it to a site

1. Plug in the LAN cable and open `http://oneping-esp32-xxxx.local` (the name and IP are in the log
   and in the router's DHCP list). Without a cable, the board opens its own WiFi with that name after
   30 seconds; join it and open `http://192.168.4.1`.
2. Enter the site's install key (dashboard → site → Install), and choose a password for the page.
   Do this on a network you trust: until a password is set, the page is open.
3. The site shows the board's name and version (`0.1.11-esp32`) within a minute.

Forgot the page password: connect **IO14 to GND** for 5 seconds while powering on. That erases all
settings; then connect the board again with the install key.

## Update

`pio run` writes `.pio/build/wt32-eth01/firmware.bin`. Upload it on the board's page → Firmware. If the
new firmware does not get onto the network before it restarts, the board goes back to the old one.

## Develop

- `lib/core`: logic without hardware (rules, ranges, request bodies). Test it on the PC with
  `pio test -e native`; this needs g++ on PATH, for example
  `~/.platformio/packages/toolchain-gccmingw32/bin`. `monitor.cpp` is a port of `Rules` in the Windows
  agent's `pinger.rs`: change both together.
- `src`: `agent` (devices + ping loop), `sync` (API), `icmp`, `scanner`, `event_queue`, `net`, `web` + `page.h`.
- `src/roots.h` holds the trusted root certificates; regenerate it with `tools/gen_roots.py`.
- The version in `src/version.h` is `<Windows version it matches>-esp32`. The dashboard enables
  features by the number, and the API never offers the Windows installer to `-esp32`.
- The token and passwords are stored unencrypted on the board's flash and are never logged.
