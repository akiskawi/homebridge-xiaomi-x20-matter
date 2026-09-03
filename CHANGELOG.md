# Changelog

## 0.1.4

- Map dock-side washing, drying, and maintenance states to Charging or Docked
  so Apple Home does not leave the vacuum in Traveling after it returns.
- Translate supported Xiaomi failures into native Matter RVC errors, including
  blocked brushes or wheels, missing bins or tanks, navigation sensors, and
  empty-water state.
- Keep Xiaomi maintenance warning 68 non-blocking because Matter operational
  errors are only valid when the vacuum itself is in the Error state.
- Remove the obsolete standalone maintenance accessory created by a short-lived
  development build.

## 0.1.3

- Improved live state confirmation after cleaning, pause, and dock commands.
- Kept room selections and current state synchronized through Matter updates.

## 0.1.2

- Kept the native Home cleaning control active while the X20+ washes its mops
  before a selected-room job.
- Made selected-room startup atomic, fail closed when current modes are
  unavailable, and reject incomplete MIoT acknowledgements.

## 0.1.1

- Fixed all local MIoT action identifiers so firmware executes commands instead
  of only acknowledging them.
- Switched selected-room cleaning to the X20+ firmware's native area-clean
  action while preserving the current vacuum and mop modes.

## 0.1.0

- Forked the Homebridge 2 Matter accessory structure from
  `homebridge-xiaomi-roborock-matter` 1.0.13.
- Replaced legacy Roborock RPCs and the old `miio` dependency with a minimal,
  dependency-free Xiaomi MIoT LAN transport.
- Added the exact status, battery, fan-mode, cleaning, docking, and room action
  mappings for `xiaomi.vacuum.c102gl`.
- Added LAN room-ID discovery from the vacuum's stored cleaning schedules.
- Corrected Matter command semantics: selecting areas is separate from starting,
  Idle stops, and Go Home docks.
- Added serialized UDP operations, non-overlapping polling, action confirmation,
  payload/codec regression tests, and Matter-handler tests.
