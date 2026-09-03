# Attribution

This local fork started from `homebridge-xiaomi-roborock-matter` 1.0.13 by
Yossi Hillali (MIT). Its Matter accessory and Homebridge platform structure
remain the foundation of this build.

The LAN transport follows the public Xiaomi miIO v2 packet format. Its design
was cross-checked against the MIT-licensed `homebridge-miot` implementation by
Marcin (2025), then rewritten in TypeScript for this single-device use case.

The fork removes the legacy `miio` npm dependency and all Roborock RPC calls.
It uses the official MIoT services/actions published for
`xiaomi.vacuum.c102gl`.

Xiaomi X20+ adaptations and subsequent modifications are Copyright (c) 2026
Federico Cardinali and are distributed under the same MIT license.
