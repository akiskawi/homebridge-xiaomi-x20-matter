# Homebridge Xiaomi X20+ Matter (LAN only)

Homebridge 2 plugin for the Xiaomi Robot Vacuum X20+ model
`xiaomi.vacuum.c102gl`. It presents the vacuum as a Matter
`RoboticVacuumCleaner`, which lets Apple Home treat it as a native vacuum
rather than a group of synthetic switches.

## What works locally

- Start whole-home cleaning, pause/stop, resume, and return to dock
- Four cleaning-intensity modes (Silent, Basic, Strong, Full Speed)
- Battery, charging, dock-side servicing, operational state, and native fault
  updates
- Matter ServiceArea room selection
- Room-ID discovery from cleaning schedules stored on the vacuum
- Find-my-robot action in the device client

Every runtime request goes directly to UDP port 54321 on the vacuum. There is
no Xiaomi account, cloud client, analytics, or remote fallback in this plugin.

## Installation

Requires Node.js 22 or newer and Homebridge 2 with Matter enabled.

Install a tagged version so future changes on `main` cannot alter a working
Homebridge setup:

```bash
npm install -g github:fedecardinali/homebridge-xiaomi-x20-matter#v0.1.4
```

The matching `npm pack` tarball is also attached to the GitHub release.

## Configuration

```json
{
  "platform": "XiaomiX20Matter",
  "name": "Xiaomi X20+ Matter",
  "devices": [
    {
      "name": "Xiaomi Robot Vacuum X20+",
      "ip": "192.168.1.100",
      "token": "00000000000000000000000000000000",
      "pollInterval": 10000,
      "rooms": [
        { "segmentId": 1, "name": "Kitchen" }
      ]
    }
  ]
}
```

The token is stored in Homebridge's local config and is never logged. Give the
vacuum a DHCP reservation so its address remains stable. Never commit a real
token or a copy of your Homebridge configuration to Git, and never post one in
an issue. The device IP can appear in normal Homebridge diagnostic logs.

Room IDs are not readable through the X20+'s normal room-list property. This
fork derives IDs from the `timer-clean` property over LAN when at least one
room-based schedule exists. Names are not present there, so configured names
override the generated `Room <id>` labels. Rooms absent from every schedule
must be listed manually.

## Compatibility notes

- This build deliberately refuses to control models other than
  `xiaomi.vacuum.c102gl`.
- The X20+ exposes an official `stop` action rather than a distinct pause RPC.
  Matter Pause uses that action; Resume starts cleaning again.
- Apple Home currently exposes Matter service areas as named selections, not
  as Xiaomi's graphical floor map or no-go-zone editor.
- Xiaomi warning 68 describes brush-life maintenance rather than an active
  cleaning failure. Matter cannot expose it as an operational error without
  disabling the vacuum controls, so this release deliberately keeps it
  non-blocking.
- Matter must be enabled and commissioned in Homebridge 2.

## Development

```bash
npm ci
npm test
npm pack --dry-run
```

This is a focused adaptation of `homebridge-xiaomi-roborock-matter`; see
`NOTICE.md` for attribution and implementation notes.
