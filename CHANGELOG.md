# Changelog

## 0.1.0-alpha.9.4

- Clarify when to adjust touch settings and when to record an issue.

## 0.1.0-alpha.9.3

- Add **Calibrate touch** in Settings to adjust finger drag speed and tolerance, and record and send reports from Performance Panel.

## 0.1.0-alpha.9.2

- Suppress unintended control-style menus during and just after touch drags.
- Prevent Navigator clicks from interrupting a touch drag and remove hover highlights on touch-only screens.

## 0.1.0-alpha.9.1

- Fix `=`, `+`, and `−` moving between tracks and interfering with browser zoom.
- Select or clear all pinned pages when creating a Section.
- Delete saved Sections and Panels from their menus. An open Panel stays editable after its preset is deleted.

## 0.1.0-alpha.9

- Save named Panel presets and switch between them and Live Project Layout from the Panel menu.
- Save groups of pinned Remote Controls pages as reusable Sections. Panel and Section files reference pages in the destination Bitwig project. Missing pages can be matched to the current Navigator page or removed.
- Pair phones and tablets over a trusted local connection with a QR code or manual entry. Reopen the panel in an approved browser or Home Screen app while sharing is on. Press P on the Bitwig computer to open Pair a Device.
- Choose hardware-style skins and per-control display styles. Fresh installs start with BW-Default, track colors off, and the mixer hidden.
- Mixer strips fit more channels before scrolling. The Navigator and pinned-page layouts adapt to narrow windows and touchscreens.
- Hiding Transport moves Panel, Sections, Add Remote Page, and Settings to the status bar. Pinned-page headers show a remove button across all skins.

## 0.1.0-alpha.8

- Added a compact Device / Project source switch to the Remote Control Navigator.
- Added project-wide Project Remotes using Bitwig's native project data and mappings.
- Kept pinned pages device-specific and protected them from Project-mode add actions.

## 0.1.0-alpha.7

- Stabilized Remote Control button feedback during bridge polling.
- Added Bitwig-native binary and stepped parameter handling.

## 0.1.0-alpha.6

First public alpha.

- Project-aware Remote Control Navigator with track, device, and page navigation.
- Up to 32 pinned Remote Controls pages with Large, Mid, and Small views.
- Optional 32-track mixer with flexible placement and width.
- Transport, project-local layout settings, editable hotkeys, and fixed status rail.
- Loopback-only bridge served by the Bitwig extension; no companion process.
- Bundled user guide, gallery, contributor documentation, CI, and MIT license.

Known limits are documented in the User Guide and [README](README.md).
