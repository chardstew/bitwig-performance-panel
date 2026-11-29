# Performance Panel

A project-aware browser surface for Bitwig Studio Remote Controls, pinned pages,
mixer channels, and transport.

**[▶ Watch the original demo](https://youtu.be/MBm-119F5nw)**

[![Watch the original Performance Panel demo](app/images/user-guide/full-main.png)](https://youtu.be/MBm-119F5nw)

Performance Panel follows the active Bitwig project and uses its existing track
names, colors, hierarchy, Remote Controls, and controller mappings. The Bitwig
extension serves the panel locally without a companion process, account, or
internet connection at runtime.

The Navigator switches between the selected device's Remote Controls and
project-wide Project Remotes. Device pages can be pinned below for persistent
access while either source is active.

## New in α9

- Save and recall full Panels, or reuse groups of pinned pages as Sections.
- Pair phones and tablets over a local connection and reopen the same panel from an approved browser or Home Screen app.
- Choose hardware-style skins and control styles, with updated mixer and touch layouts.

## Install

1. Download and unzip the package from the
   [Releases page](https://github.com/chardstew/bitwig-performance-panel/releases).
2. Drag `PerformancePanel.bwextension` onto an open Bitwig Studio window.
3. In **Settings → Controllers**, add **CHXRD → Performance Panel**.
4. Open <http://127.0.0.1:32146> in Chrome.

If drag installation is unavailable, copy the file to the Bitwig Studio
`Extensions` directory for your operating system, restart Bitwig, and continue
from step 3.

The [User Guide](https://chardstew.com/bitwig-performance-panel) covers
navigation, pinned pages, layout, hotkeys, and connection troubleshooting.
Installing the page as a Chrome app is recommended for a dedicated window
without browser toolbars.

To update from an earlier alpha, replace the existing extension, restart Bitwig, and reopen your usual panel shortcut.

## Screenshots

| Live controls, mixer, and pinned pages | Remote Controls on iPad |
| --- | --- |
| ![Live Remote Controls above the mixer and pinned pages](app/images/user-guide/june-10-desktop.jpg) | ![Four columns of pinned pages above the Navigator on iPad in landscape](app/images/user-guide/tablet-navigator-bottom.jpg) |

| Mixer in the pinned-page grid | Recall a saved Panel |
| --- | --- |
| ![Quarter-width mixer alongside pinned Remote Controls pages](app/images/user-guide/onda-quarter-mixer.jpg) | ![Saved Panel with the Panel menu open](app/images/user-guide/saved-panel-and-menu.jpg) |

[Full gallery and User Guide](https://chardstew.com/bitwig-performance-panel#gallery)

## Development

Requirements: JDK 21, Node.js 20, `curl`, and `zip`. Set `JAVA_HOME` if needed. On Apple Silicon, the build also checks the Homebrew OpenJDK 21 path.

```sh
./scripts/test.sh
```

See [CONTRIBUTING.md](CONTRIBUTING.md), the current
[architecture](docs/architecture.md), and [protocol v1](protocol/v1.md).

To add a hardware skin from source, add an entry in the [skin catalog](app/skins/catalog.mjs)
and a stylesheet alongside [Mügi](app/skins/mugi.css). Scope the stylesheet to the new skin ID.
The same stylesheet covers the panel shell and the shared knobs, faders, buttons, and
keypads. The renderer supplies their layout, values, and input behavior.

Current development testing is on macOS with Bitwig Studio 6.1.3 and Chrome.
Windows and Linux reports are welcome.

## Scope

Performance Panel is alpha software built only on Bitwig's public Extension API.
It does not process audio. Device-modulator enumeration is not currently exposed
by the public API and is not simulated.

Independent community software; not affiliated with or endorsed by Bitwig GmbH.
Released under the [MIT License](LICENSE).
