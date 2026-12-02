import test from "node:test";
import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import { inferControlKind, normalizeControlValue } from "./control-kind.mjs";
import { HOTKEY_ACTIONS, defaultHotkeys, formatHotkey, hotkeyFromEvent } from "./hotkeys.mjs";

import { isTouchContextMenu, suppressDragMenu } from "./touch-menu.mjs";

test("touch menu guard distinguishes touch-generated menus from mouse and pen", () => {
  assert.equal(isTouchContextMenu({ pointerType: "touch" }), true);
  assert.equal(isTouchContextMenu({ pointerType: "mouse", sourceCapabilities: { firesTouchEvents: true } }), true);
  assert.equal(isTouchContextMenu({ pointerType: "mouse", sourceCapabilities: { firesTouchEvents: false } }), false);
  assert.equal(isTouchContextMenu({ pointerType: "pen" }), false);
  assert.equal(isTouchContextMenu({}), false);
});

test("a touch drag blocks its menu through lift but preserves deliberate clicks", () => {
  const touch = { pointerType: "touch", timeStamp: 1000 };
  const rightClick = { pointerType: "mouse", timeStamp: 1000 };
  assert.equal(suppressDragMenu(touch, true), true);
  assert.equal(suppressDragMenu(touch, false, 950), true);
  assert.equal(suppressDragMenu(touch, false, 590), false);
  assert.equal(suppressDragMenu(touch, false), false);
  assert.equal(suppressDragMenu(rightClick, true, 950), false);
});

test("offline state never substitutes fabricated project data", async () => {
  const app = await readFile(new URL("./app.js", import.meta.url), "utf8");
  const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
  assert.doesNotMatch(app, /demo-state|loadDemo|OFFLINE DEMO|showing demo data/);
  assert.doesNotMatch(html, /value="120\.00"|>1\.1\.1\.00<|>4\/4</);
  assert.match(app, /render\(offlineState\(\)\)/);
});

test("app contains no external runtime dependency", async () => {
  const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
  assert.doesNotMatch(html, /(?:src|href)=["']https?:\/\/(?!localhost:32146\/)/);
  assert.match(html, /Performance Panel/);
});

test("published protocol documents every implemented command", async () => {
  const protocol = await readFile(new URL("../../protocol/v1.md", import.meta.url), "utf8");
  const extension = await readFile(
    new URL("../../bitwig-extension/src/com/chxrd/performancepanel/PerformancePanelExtension.java", import.meta.url),
    "utf8",
  );
  const actions = [...extension.matchAll(/case "([^"]+)"/g)].map((match) => match[1]);
  assert.ok(actions.length > 30);
  for (const action of actions) {
    assert.match(protocol, new RegExp(`action=${action}(?:[&\\n])`), `missing protocol command: ${action}`);
  }
  assert.match(protocol, /"mixerWidth": "half"/);
  assert.doesNotMatch(protocol, /mixerView|set-mixer-view|toggle-mixer-(?:mute|solo|arm)/);
});

test("bundled user guide explains setup, saved pages, mixer, and local connection", async () => {
  const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
  const guide = await readFile(new URL("../guide.html", import.meta.url), "utf8");
  await access(new URL("../guide.css", import.meta.url));
  await access(new URL("../guide.js", import.meta.url));
  await access(new URL("../images/user-guide/simple.png", import.meta.url));
  await access(new URL("../images/user-guide/simple-w-mixer.png", import.meta.url));
  await access(new URL("../images/user-guide/simple-w-nav.png", import.meta.url));
  await access(new URL("../images/user-guide/complex-w-mixer.png", import.meta.url));
  await access(new URL("../images/user-guide/comp-no-mix.png", import.meta.url));
  await access(new URL("../images/user-guide/comp-small-mix.png", import.meta.url));
  await access(new URL("../images/user-guide/blank.png", import.meta.url));
  await access(new URL("../images/user-guide/full-main.png", import.meta.url));
  await access(new URL("../images/user-guide/settings.png", import.meta.url));
  assert.match(html, /href="\/app\/guide\.html"/);
  assert.match(html, /target="_blank" rel="noopener external"/);
  assert.match(guide, /Settings → Controllers/);
  assert.match(guide, /Drag <code>PerformancePanel\.bwextension<\/code> onto an open Bitwig Studio window/);
  assert.match(guide, /Extensions<\/code> directory for your operating system/);
  assert.match(guide, /pin up to 32 device pages/i);
  assert.doesNotMatch(guide, /Exclusive Solo/);
  assert.match(guide, /Install page as app/);
  assert.match(guide, /<b>Recommended<\/b>/);
  assert.match(guide, /removes Chrome's toolbars and creates a standalone Performance Panel shortcut/);
  assert.match(guide, /32 REMOTE PAGES/);
  assert.match(guide, /Control Bitwig from your phone, tablet, or a second screen\./);
  assert.match(guide, /LOCAL · NO ACCOUNT/);
  assert.match(guide, /<b>DEV<\/b> shows the selected track, device, and Remote Controls page/);
  assert.match(guide, /<b>PROJ<\/b> switches the same eight controls to Bitwig's project-wide Remote Controls/);
  assert.match(guide, /Use <b>PROJ<\/b> for Project Remotes/);
  assert.match(guide, /Each stays linked to its Bitwig track and device/);
  assert.doesNotMatch(guide, /class="view-list"/);
  assert.doesNotMatch(guide, /where supported/);
  assert.match(guide, /Settings controls page size, visibility, track colors, and panel labels/);
  assert.match(guide, /Bitwig remains the source for track hierarchy/);
  assert.match(guide, /Existing MIDI and controller mappings carry straight through/);
  assert.match(guide, /When the active Bitwig project changes, Performance Panel follows it/);
  assert.match(guide, /Edit Hotkeys/);
  assert.match(guide, /Macro, Macro-4, Button, Buttons/);
  assert.match(guide, /Focused bug reports, Bitwig API findings, and tested implementations are welcome/);
  assert.match(guide, /https:\/\/chardstew\.com/);
  assert.match(guide, /MIT LICENSE/);
  assert.match(guide, /<h3>Simple \(no mixer\)<\/h3>/);
  assert.match(guide, /<h3>Dense \(no mixer\)<\/h3>/);
  assert.match(guide, /<h3>Dense \+ small mixer<\/h3>/);
  assert.match(guide, /<h3>Waiting for a session<\/h3>/);
  assert.match(guide, /<h3>Settings<\/h3>/);
  assert.match(guide, /<h2>Example Panel Setups<\/h2>/);
  assert.match(guide, /stays empty rather than showing placeholder data/);
  assert.match(guide, /Navigator shown, mixer hidden, and four pinned pages in Mid view \(4×2\)\./);
  assert.match(guide, /Navigator hidden, full-width mixer above, and two pinned pages in Large view \(8×1\)\./);
  assert.match(guide, /Navigator hidden, half-width mixer alongside 14 pinned pages/);
  assert.ok(guide.indexOf("simple-w-nav.png") < guide.indexOf("simple.png"));
  assert.ok(guide.indexOf("blank.png") < guide.indexOf("simple-w-nav.png"));
  assert.ok(guide.indexOf("comp-no-mix.png") < guide.indexOf("complex-w-mixer.png"));
  assert.ok(guide.indexOf("complex-w-mixer.png") < guide.indexOf("settings.png"));
  assert.ok(guide.indexOf("full-main.png") < guide.indexOf('id="start"'));
  assert.match(guide, /id="gallery-dialog"/);
  assert.match(guide, /class="gallery-open guide-overview"/);
  assert.match(guide, /The desktop connection stays on this computer/);
  assert.match(guide, /one Bitwig controller extension with a browser interface bundled inside it/);
  assert.match(guide, /serves the interface and current state over local HTTP/);
  assert.doesNotMatch(guide, /BACK TO PANEL/);
  assert.doesNotMatch(guide, /All three arrow pairs wrap/);
  assert.doesNotMatch(guide, /releases its panel slot/);
});

test("hotkey editor exposes defaults and optional panel actions", async () => {
  const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
  const styles = await readFile(new URL("../styles.css", import.meta.url), "utf8");
  assert.match(html, /id="hotkeys-open"[^>]*>EDIT HOTKEYS/);
  assert.match(html, /id="hotkey-dialog"/);
  assert.match(html, /Select a binding, then press key\/shortcut\. Backspace clears\./);
  assert.match(styles, /\.hotkey-dialog::backdrop/);
  assert.equal(defaultHotkeys()["play-stop"], "Space");
  assert.equal(defaultHotkeys().metronome, "C");
  assert.equal(defaultHotkeys()["previous-track"], "");
  assert.equal(defaultHotkeys()["pair-device"], "P");
  assert.ok(HOTKEY_ACTIONS.some(({ id }) => id === "toggle-transport-bar"));
  assert.ok(HOTKEY_ACTIONS.some(({ id }) => id === "toggle-remote-controls"));
  assert.ok(HOTKEY_ACTIONS.some(({ id }) => id === "toggle-mixer"));
  assert.ok(HOTKEY_ACTIONS.some(({ id }) => id === "toggle-remote-source"));
  assert.equal(hotkeyFromEvent({ key: "z", code: "KeyZ", metaKey: true, ctrlKey: false, altKey: false, shiftKey: true }), "Mod+Shift+Z");
  assert.equal(formatHotkey("Mod+Shift+Z", true), "⌘⇧Z");
});

test("unimplemented preset browsing stays out of the interface", async () => {
  const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
  const app = await readFile(new URL("./app.js", import.meta.url), "utf8");
  const extension = await readFile(
    new URL("../../bitwig-extension/src/com/chxrd/performancepanel/PerformancePanelExtension.java", import.meta.url),
    "utf8",
  );
  assert.doesNotMatch(html, /id="(?:previous-preset|next-preset|preset|preset-count)"/);
  assert.doesNotMatch(app, /Preset browsing is not available yet/);
  assert.doesNotMatch(app, /command\("(?:previous|next)-preset"/);
  assert.doesNotMatch(extension, /switchToPreviousPreset|switchToNextPreset/);
});

test("navigation counts stay orange when track color is enabled", async () => {
  const styles = await readFile(new URL("../styles.css", import.meta.url), "utf8");
  assert.match(styles, /\.control-bank \.selection span em \{ color: var\(--orange\); \}/);
  assert.doesNotMatch(styles, /\.control-bank \.selection span em \{ color: var\(--live-accent\); \}/);
});

test("controls poll responsively without rebuilding unchanged controls", async () => {
  const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
  const app = await readFile(new URL("./app.js", import.meta.url), "utf8");
  assert.doesNotMatch(html, /<b>LATENCY<\/b>/);
  assert.match(app, /const POLL_MS = 100/);
  assert.match(app, /if \(renderKey === liveRenderKey\) \{/);
  assert.match(app, /updateRemoteArticle\(article, remote\)/);
  assert.match(app, /if \(renderKey === savedRenderKey\) \{/);
  assert.match(app, /button\.addEventListener\("pointerdown"/);
  assert.match(app, /button\.classList\.toggle\("on", nextOn\)/);
  assert.match(app, /pendingRemoteButtons\.set\(controlKey/);
  assert.doesNotMatch(app, /input\.addEventListener\("pointerup", \(\) => \{\s*sendValue/);
});

test("browser controls bypass hardware takeover and write immediately", async () => {
  const extension = await readFile(
    new URL("../../bitwig-extension/src/com/chxrd/performancepanel/PerformancePanelExtension.java", import.meta.url),
    "utf8",
  );
  assert.match(extension, /value\(\)\.setImmediately\(clamp\(value\)\)/);
});

test("local server serves JavaScript modules with a browser-safe MIME type", async () => {
  const server = await readFile(new URL("../../scripts/serve.mjs", import.meta.url), "utf8");
  assert.match(server, /"\.mjs": "text\/javascript; charset=utf-8"/);
  assert.match(server, /"\.ttf": "font\/ttf"/);
});

test("bridge accepts only local panel command origins and names port collisions", async () => {
  const bridge = await readFile(
    new URL("../../bitwig-extension/src/com/chxrd/performancepanel/BridgeServer.java", import.meta.url),
    "utf8",
  );
  const extension = await readFile(
    new URL("../../bitwig-extension/src/com/chxrd/performancepanel/PerformancePanelExtension.java", import.meta.url),
    "utf8",
  );
  assert.match(bridge, /trustedOrigin\(exchange\)/);
  assert.match(bridge, /origin\.equals\(requestOrigin\)/);
  assert.match(bridge, /"http:\/\/127\.0\.0\.1:32147"\.equals\(requestOrigin\)/);
  assert.match(bridge, /respond\(exchange, 403,[^\n]+\{\\"error\\":\\"origin\\"\}/);
  assert.match(extension, /could not open 127\.0\.0\.1:" \+ PORT/);
});

test("control kinds are inferred generically from Bitwig display values", () => {
  assert.equal(inferControlKind({ steps: 2, display: "A" }), "toggle");
  assert.equal(inferControlKind({ steps: 5, display: "III" }), "stepped");
  assert.equal(inferControlKind({ display: "On" }), "toggle");
  assert.equal(inferControlKind({ display: "Off" }), "toggle");
  assert.equal(inferControlKind({ display: "37.6 %" }), "continuous");
  assert.equal(normalizeControlValue({ steps: 5 }, 0.62), 0.5);
  assert.equal(normalizeControlValue({}, 0.62), 0.62);
});

test("Bitwig parameter metadata drives binary and stepped controls", async () => {
  const extension = await readFile(
    new URL("../../bitwig-extension/src/com/chxrd/performancepanel/PerformancePanelExtension.java", import.meta.url),
    "utf8",
  );
  const savedBank = await readFile(
    new URL("../../bitwig-extension/src/com/chxrd/performancepanel/SavedRemoteBank.java", import.meta.url),
    "utf8",
  );
  assert.match(extension, /interest\(parameter\.discreteValueCount\(\)\)/);
  assert.match(extension, /"\\\"steps\\\":"/);
  assert.match(savedBank, /interest\(parameter\.discreteValueCount\(\)\)/);
});

test("saved banks expose hierarchy while navigation filters remain explicit", async () => {
  const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
  const app = await readFile(new URL("./app.js", import.meta.url), "utf8");
  const extension = await readFile(
    new URL("../../bitwig-extension/src/com/chxrd/performancepanel/PerformancePanelExtension.java", import.meta.url),
    "utf8",
  );
  assert.match(html, /id="include-groups"/);
  assert.match(html, />Include Group Tracks</);
  assert.match(html, />Include FX Tracks</);
  assert.match(html, />Include Master Track</);
  assert.match(app, /bank\.trackPath \|\| bank\.track/);
  assert.match(app, /set-include-groups/);
  assert.match(extension, /getBooleanSetting\("Include Group Tracks", "Navigation", true\)/);
  assert.match(extension, /getBooleanSetting\("Include FX Tracks", "Navigation", true\)/);
  assert.match(extension, /getBooleanSetting\("Include Master Track", "Navigation", true\)/);
  assert.match(extension, /!entry\.track\(\)\.isGroup\(\)\.get\(\)/);
  assert.match(extension, /case MASTER -> includeMasterTrack\.get\(\)/);
});

test("continuous controls support knob drag and keyboard input", async () => {
  const app = await readFile(new URL("./app.js", import.meta.url), "utf8");
  const styles = await readFile(new URL("../styles.css", import.meta.url), "utf8");
  assert.match(app, /knob\.addEventListener\("pointermove"/);
  assert.match(app, /knob\.addEventListener\("keydown"/);
  assert.match(app, /role="slider"/);
  assert.match(styles, /cursor: ns-resize/);
});

test("saved banks expose one persistent valid view selector with blank empty slots", async () => {
  const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
  const app = await readFile(new URL("./app.js", import.meta.url), "utf8");
  const styles = await readFile(new URL("../styles.css", import.meta.url), "utf8");
  const layout = await readFile(new URL("../remote-layout.css", import.meta.url), "utf8");
  const roids = await readFile(new URL("../roids/index.html", import.meta.url), "utf8");
  const extension = await readFile(
    new URL("../../bitwig-extension/src/com/chxrd/performancepanel/PerformancePanelExtension.java", import.meta.url),
    "utf8",
  );
  assert.match(html, />Pinned Pages per Row</);
  assert.match(html, /value="linear">Large — 1 across/);
  assert.match(html, /value="grid">Mid — Up to 2 across/);
  assert.match(html, /value="compact">Small — Up to 4 across/);
  assert.match(html, /value="full">Full<\/option>/);
  assert.match(html, /value="half">Half<\/option>/);
  assert.match(html, /value="quarter">Quarter<\/option>/);
  assert.doesNotMatch(html, /Saved Bank Size/);
  assert.match(app, /BANK_VIEWS = new Set\(\["linear", "grid", "compact"\]\)/);
  assert.match(app, /set-bank-view/);
  assert.match(app, /remote\.exists === false \|\| \(!remote\.name && !remote\.display\)/);
  assert.match(html, /href="\/app\/remote-layout\.css"/);
  assert.match(roids, /href="\.\.\/remote-layout\.css"/);
  assert.match(layout, /@container saved-pages \(min-width: 590px\)[\s\S]*?--page-columns: 2/);
  assert.match(layout, /@container saved-pages \(min-width: 888px\)[\s\S]*?--page-columns: 3/);
  assert.match(layout, /@container saved-pages \(min-width: 1186px\)[\s\S]*?--page-columns: 4/);
  assert.match(layout, /@container remote-page \(width < 284px\)[\s\S]*?--remote-columns: 2/);
  assert.match(styles, /grid-template-columns: repeat\(var\(--remote-columns, 4\), minmax\(0, 1fr\)\)/);
  assert.match(layout, /@container remote-page \(min-width: 620px\)[\s\S]*?--remote-columns: 8/);
  assert.match(layout, /@container remote-page \(min-width: 700px\)[\s\S]*?--knob-size: 58px/);
  assert.match(styles, /\.saved-bank \{[^}]*grid-template-columns: minmax\(0, 1fr\)/s);
  assert.match(styles, /\.remote\.empty \{ display: block; \}/);
  assert.match(extension, /getDocumentState\(\)\.getEnumSetting/);
  assert.match(extension, /"Linear", "Rectangular"/);
  assert.match(extension, /"Large", "Medium", "Small"/);
  assert.match(extension, /private void setBankView/);
  assert.match(extension, /private String bankView/);
  assert.match(extension, /remotePages/);
});

test("actual modulator capability stays honest until Bitwig exposes it", async () => {
  const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
  const app = await readFile(new URL("./app.js", import.meta.url), "utf8");
  const styles = await readFile(new URL("../styles.css", import.meta.url), "utf8");
  const extension = await readFile(
    new URL("../../bitwig-extension/src/com/chxrd/performancepanel/PerformancePanelExtension.java", import.meta.url),
    "utf8",
  );
  const docs = await readFile(new URL("../../docs/modulators.md", import.meta.url), "utf8");
  assert.doesNotMatch(html, /show-modulators|modulators-panel/i);
  assert.doesNotMatch(app, /renderModulators|set-modulator-remote/);
  assert.doesNotMatch(extension, /createCursorRemoteControlsPage\([^;]+"lfo"|getModulationSource/);
  assert.match(extension, /modulators.*available.*false.*items/);
  assert.match(docs, /behave like Saved Banks/);
  assert.match(docs, /stable track path/);
  assert.match(docs, /Remote Controls pages are not substitutes/);
  assert.doesNotMatch(html, /preview|coming soon/i);
  assert.doesNotMatch(styles, /modulator-grid|modulator-controls/);
});

test("retired interface paths do not remain in production code", async () => {
  const styles = await readFile(new URL("../styles.css", import.meta.url), "utf8");
  const extension = await readFile(
    new URL("../../bitwig-extension/src/com/chxrd/performancepanel/PerformancePanelExtension.java", import.meta.url),
    "utf8",
  );
  assert.doesNotMatch(styles, /section-heading|eyebrow/);
  assert.doesNotMatch(extension, /case "save-bank"|case "set-bank-layout"|case "set-bank-size"/);
});

test("the primary action uses Bitwig Remote Controls page language", async () => {
  const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
  assert.match(html, /class="add-page-icon"[^>]*>＋<\/span>\s*<span id="save-bank-label">ADD REMOTE PAGE<\/span>/);
  assert.match(html, /id="sections-open"[^>]*>SECTIONS<\/button>\s*<button [^>]*id="save-bank"/);
  assert.doesNotMatch(html, /(?:ADD|SAVE) BANK/);
  const app = await readFile(new URL("./app.js", import.meta.url), "utf8");
  assert.match(app, /command\("add-bank"\)/);
});

test("transport glyphs are optically centered and control tiles omit ordinal labels", async () => {
  const app = await readFile(new URL("./app.js", import.meta.url), "utf8");
  const styles = await readFile(new URL("../styles.css", import.meta.url), "utf8");
  assert.match(styles, /#transport-undo svg, #transport-redo svg \{ transform: translateY\(2px\); \}/);
  assert.match(styles, /body \{[^}]*cursor: default;/s);
  assert.doesNotMatch(app, /class="remote-index"/);
  assert.doesNotMatch(styles, /\.remote-index/);
});

test("transport bar exposes compact transport and editable project labels", async () => {
  const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
  const app = await readFile(new URL("./app.js", import.meta.url), "utf8");
  const styles = await readFile(new URL("../styles.css", import.meta.url), "utf8");
  const extension = await readFile(
    new URL("../../bitwig-extension/src/com/chxrd/performancepanel/PerformancePanelExtension.java", import.meta.url),
    "utf8",
  );
  assert.match(html, /id="panel-title-setting"/);
  assert.match(html, /id="panel-subtitle-setting"/);
  assert.match(html, /id="transport-play"/);
  assert.match(html, /id="transport-tempo"/);
  assert.match(html, /id="transport-play"[^>]*>\s*<svg/);
  assert.match(html, /id="panel-picker"[^>]*popovertarget="panel-picker-menu"/);
  assert.match(html, /id="settings-toggle"[^>]*>[\s\S]*?<svg/);
  assert.match(app, /command\("transport-play"\)/);
  assert.match(app, /command\("set-tempo"/);
  assert.match(app, /command\("set-panel-title"/);
  assert.match(extension, /host\.createTransport\(\)/);
  assert.match(extension, /getStringSetting\(\s*"Panel Name"/s);
  assert.match(extension, /transport\.tempo\(\)\.setRaw/);
  assert.match(styles, /\.transport \{/);
  assert.match(styles, /grid-template-columns: minmax\(0, 1fr\) auto minmax\(max-content, 1fr\)/);
  assert.match(styles, /@media \(max-width: 680px\)/);
});

test("transport exposes undo redo and guarded keyboard shortcuts", async () => {
  const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
  const app = await readFile(new URL("./app.js", import.meta.url), "utf8");
  const extension = await readFile(
    new URL("../../bitwig-extension/src/com/chxrd/performancepanel/PerformancePanelExtension.java", import.meta.url),
    "utf8",
  );
  assert.match(html, /id="transport-undo"/);
  assert.match(html, /id="transport-redo"/);
  assert.match(app, /const binding = hotkeyFromEvent\(event\);\s*if \(!binding\) return;/);
  assert.match(app, /runHotkey\(action\.id\)/);
  assert.match(app, /target\.matches\("input, select, textarea, button"\)/);
  assert.match(extension, /application = host\.createApplication\(\)/);
  assert.match(extension, /case "undo" -> application\.undo\(\)/);
  assert.match(extension, /case "redo" -> application\.redo\(\)/);
  assert.match(extension, /createBeatTimeFormatter\("\."\s*,\s*1,\s*1,\s*1,\s*2\)/);
  assert.match(extension, /getFormatted\(positionFormatter\)/);
});

test("the Remote Control Navigator hides as one section", async () => {
  const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
  const app = await readFile(new URL("./app.js", import.meta.url), "utf8");
  const extension = await readFile(
    new URL("../../bitwig-extension/src/com/chxrd/performancepanel/PerformancePanelExtension.java", import.meta.url),
    "utf8",
  );
  assert.match(html, /id="show-remote-controls"[^>]*checked/);
  assert.match(app, /controlBank\.hidden = !showRemoteControls/);
  assert.match(app, /set-show-remote-controls/);
  assert.match(app, /pendingSettings\.set\("showRemoteControls", value\)/);
  assert.match(app, /pendingSettings\.set\("includeGroups", value\)/);
  assert.match(html, /id="remote-controls-position"[\s\S]*value="top"[\s\S]*value="bottom"/);
  assert.match(app, /pendingSettings\.set\("remoteControlsPosition", position\)/);
  assert.match(app, /function layoutPanels\(\)/);
  assert.match(html, /Show Remote Control Navigator/);
  assert.match(html, /Navigator Position/);
  assert.match(html, /TRACK TYPES/);
  assert.doesNotMatch(html, /NAVIGATOR \+ MIXER ＋ ALL/);
  assert.doesNotMatch(html, />TOOLS</);
  assert.doesNotMatch(html, /<strong>Panel settings<\/strong>/);
  assert.ok(html.indexOf("PINNED PAGES") > html.indexOf("TRACK TYPES"));
  assert.match(html, /Pinned Pages per Row/);
  assert.match(html, /class="setting-row scoped-setting"[\s\S]*id="include-groups"/);
  assert.match(html, /class="setting-row scoped-setting"[\s\S]*id="include-effect-tracks"/);
  assert.match(html, /class="setting-row scoped-setting"[\s\S]*id="include-master-track"/);
  assert.match(extension, /"Remote Controls Position", "Performance Panel", new String\[\] \{"Top", "Bottom"\}, "Top"/);
  assert.match(app, /if \(liveValue === pendingValue\) pendingSettings\.delete\(key\)/);
  assert.match(extension, /"Show Remote Controls", "Performance Panel", true/);
  assert.match(html, /id="source-device"[^>]*>DEV<\/button>/);
  assert.match(html, /id="source-project"[^>]*>PROJ<\/button>/);
  assert.match(app, /command\("set-remote-source"/);
  assert.match(extension, /getProject\(\)\.getRootTrackGroup\(\)/);
  assert.match(extension, /projectRoot\.createCursorRemoteControlsPage\(REMOTE_COUNT\)/);
  assert.doesNotMatch(extension, /performance-panel-project-remotes-/);
  assert.match(extension, /case "set-remote-source"/);
  assert.doesNotMatch(html, /<b>Project Remotes<\/b>/);
});

test("hiding transport moves the panel actions to the status bar", async () => {
  const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
  const app = await readFile(new URL("./app.js", import.meta.url), "utf8");
  const styles = await readFile(new URL("../styles.css", import.meta.url), "utf8");
  const extension = await readFile(
    new URL("../../bitwig-extension/src/com/chxrd/performancepanel/PerformancePanelExtension.java", import.meta.url),
    "utf8",
  );
  assert.match(html, /id="show-transport-bar"[^>]*checked/);
  assert.match(app, /topbar\.classList\.toggle\("transport-hidden", !showTransportBar\)/);
  assert.match(app, /\$\("message"\)\.before\(actions\)/);
  assert.match(app, /const fullLabel = !compactToolbar\.matches/);
  assert.match(app, /saveButton\.setAttribute\("aria-label", fullLabel \? "＋ ADD REMOTE PAGE" : "＋ PAGE"\)/);
  assert.match(app, /saveButton\.disabled = project/);
  assert.match(app, /compactToolbar\.matches && showTransportBar && showRemoteControls/);
  assert.match(app, /actions\.prepend\(source\)/);
  assert.match(app, /Project Remotes remain available in the Navigator/);
  assert.match(app, /pendingSettings\.set\("showTransportBar", value\)/);
  assert.match(styles, /\.topbar\.transport-hidden > \.transport \{ display: none; \}/);
  assert.doesNotMatch(styles, /\.transport-hidden[^{}]*\.title-block[^{}]*\{[^}]*display:\s*none/);
  assert.match(extension, /"Show Transport Bar", "Performance Panel", true/);
  assert.match(extension, /case "set-show-transport-bar" -> showTransportBar\.set/);
  assert.match(extension, /if \(remoteSource == RemoteSource\.PROJECT\) return/);
  assert.match(extension, /json\.append\("\\\"showTransportBar\\\":"\)/);
});

test("page titles omit the project root and repeated device names, and disambiguate duplicate track names", async () => {
  const { pageTitleParts } = await import("./panel-library.mjs");
  assert.deepEqual(pageTitleParts([
    { track: "Project / Synths / Sampler", device: "Sampler", page: "Playhead" },
    { track: "Project / Synths / Sampler", device: "Reverb", page: "Main" },
    { track: "Project / Live / Bass", device: "Stepwise", page: "Pattern" },
    { track: "Project / Studio / Bass", device: "Stepwise", page: "Pattern" },
  ]), [
    { trackLabel: "Sampler", deviceLabel: "", context: "Sampler", name: "Playhead", detail: "Synths · Sampler · Playhead" },
    { trackLabel: "Sampler", deviceLabel: "Reverb", context: "Sampler · Reverb", name: "Main", detail: "Synths · Sampler · Reverb · Main" },
    { trackLabel: "Live › Bass", deviceLabel: "Stepwise", context: "Live › Bass · Stepwise", name: "Pattern", detail: "Live · Bass · Stepwise · Pattern" },
    { trackLabel: "Studio › Bass", deviceLabel: "Stepwise", context: "Studio › Bass · Stepwise", name: "Pattern", detail: "Studio · Bass · Stepwise · Pattern" },
  ]);
});

test("track navigation de-duplicates overlapping Bitwig banks by channel id", async () => {
  const extension = await readFile(
    new URL("../../bitwig-extension/src/com/chxrd/performancepanel/PerformancePanelExtension.java", import.meta.url),
    "utf8",
  );
  assert.match(extension, /LinkedHashMap<String, TrackEntry>/);
  assert.match(extension, /"channel:" \+ channelId/);
  assert.match(extension, /trackKindPriority/);
  assert.match(extension, /append\(navigationTracks\.size\(\)\)/);
  assert.match(extension, /selectedTrackEntryIndex\(navigationTracks\)/);
  assert.match(extension, /for \(final TrackEntry entry : navigableTrackEntries\(\)\)/);
  assert.match(extension, /Math\.floorMod\(selectedIndex \+ direction, entries\.size\(\)\)/);
  assert.match(extension, /Math\.floorMod\(device\.position\(\)\.get\(\) \+ direction, count\)/);
});

test("mixer separates placement and width with persistent track channels", async () => {
  const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
  const app = await readFile(new URL("./app.js", import.meta.url), "utf8");
  const extension = await readFile(
    new URL("../../bitwig-extension/src/com/chxrd/performancepanel/PerformancePanelExtension.java", import.meta.url),
    "utf8",
  );
  const mixerChannel = await readFile(
    new URL("../../bitwig-extension/src/com/chxrd/performancepanel/MixerChannel.java", import.meta.url),
    "utf8",
  );
  assert.match(html, /id="show-mixer"/);
  assert.match(html, /id="mixer-placement"/);
  assert.match(html, /id="mixer-width"/);
  assert.match(html, />With Banks</);
  assert.match(html, /value="full">Full<\/option>/);
  assert.match(html, /value="half">Half<\/option>/);
  assert.match(html, /value="quarter">Quarter<\/option>/);
  assert.doesNotMatch(html, />Compact</);
  assert.match(app, /currentMixerPosition === "banks"/);
  assert.match(app, /currentMixerWidth/);
  assert.match(app, /section\.dataset\.sectionKey = "mixer"/);
  assert.match(app, /set-section-order/);
  assert.match(app, /updateMixerValues/);
  assert.match(extension, /case "add-mixer-track"/);
  assert.match(extension, /case "add-mixer-all"/);
  assert.match(extension, /MIXER_TRACK_COUNT = 32/);
  assert.doesNotMatch(extension, /entry\.kind\(\) == TrackKind\.MASTER/);
  assert.doesNotMatch(extension, /ensureMasterMixerChannel/);
  assert.doesNotMatch(extension, /MASTER_MIXER_INDEX|MIXER_CHANNEL_COUNT/);
  assert.match(extension, /interest\(track\.channelId\(\)\)/);
  assert.match(extension, /interest\(candidate\.channelId\(\)\)/);
  assert.match(extension, /showMixer\.get\(\)/);
  assert.match(mixerChannel, /createCursorTrack/);
  assert.match(mixerChannel, /addVuMeterObserver/);
  assert.match(mixerChannel, /String path\(\)/);
  assert.match(mixerChannel, /track\.solo\(\)\.toggle\(exclusive\)/);
  assert.match(html, /id="exclusive-solo"/);
  assert.match(app, /set-exclusive-solo/);
  assert.match(extension, /exclusiveSolo\.get\(\)/);
});

test("mixer channels are dense, ordered, complete, and optimistically responsive", async () => {
  const app = await readFile(new URL("./app.js", import.meta.url), "utf8");
  const styles = await readFile(new URL("../styles.css", import.meta.url), "utf8");
  const extension = await readFile(
    new URL("../../bitwig-extension/src/com/chxrd/performancepanel/PerformancePanelExtension.java", import.meta.url),
    "utf8",
  );
  assert.match(app, /filter\(\(channel\) => channel\.pinned && channel\.exists\)/);
  assert.match(app, /Number\(left\.master\) - Number\(right\.master\)/);
  assert.match(app, /mixer-track-number/);
  assert.match(app, /Level ·/);
  assert.match(app, /Pan ·/);
  assert.match(app, /<button class="mixer-remove"/);
  assert.doesNotMatch(app, /channel\.master \? ""/);
  assert.match(app, /bindValueControl\("\.pan-control", "pan", "set-mixer-pan", false\)/);
  assert.match(app, /pendingMixerButtons/);
  assert.match(app, /set-mixer-mute/);
  assert.match(app, /set-mixer-solo/);
  assert.match(extension, /case "set-mixer-mute"/);
  assert.match(extension, /trackNumber/);
  assert.match(extension, /field\(json, "kind", mixerTrackKind\(channel\)\)/);
  assert.match(extension, /case EFFECT -> "effect"/);
  assert.match(extension, /case MAIN -> bestMatch\.track\(\)\.isGroup\(\)\.get\(\) \? "group" : "track"/);
  assert.doesNotMatch(extension, /case "toggle-mixer-mute"/);
  for (const state of ["mute", "solo", "arm"]) {
    assert.ok(styles.includes(`.${state}-control { --mixer-switch-state: var(--mixer-${state},`));
  }
  assert.match(styles, /\.mixer-card \.mixer-grid \{[^}]*overflow-x: auto[^}]*overflow-y: hidden/s);
  assert.doesNotMatch(styles, /mixer-channel \.pan-control,[^}]*display: none/s);
});

test("full mixer stays mounted so polling cannot cancel pointer interactions", async () => {
  const app = await readFile(new URL("./app.js", import.meta.url), "utf8");
  const styles = await readFile(new URL("../styles.css", import.meta.url), "utf8");
  assert.match(app, /if \(panel\.previousElementSibling !== anchor\) anchor\.after\(panel\)/);
  assert.match(app, /anchor = panel/);
  assert.match(app, /\$\("mixer-grid"\)\.style\.setProperty\("--mixer-columns"/);
  assert.match(styles, /\.mixer-grid \{[^}]*flex-flow: row nowrap[^}]*overflow-x: auto/s);
  assert.doesNotMatch(app, /mixerPanel\.replaceWith/);
});

test("bank mixer stays a single scalable row with custom channel strips", async () => {
  const app = await readFile(new URL("./app.js", import.meta.url), "utf8");
  const styles = await readFile(new URL("../styles.css", import.meta.url), "utf8");
  assert.doesNotMatch(app, /compactMixerPage|compactMixerCapacity|class="mixer-page"|data-action="previous-page"|data-action="next-page"/);
  assert.match(styles, /\.mixer-channel-name[^}]*writing-mode: vertical-rl/s);
  assert.match(styles, /\.volume-control::after/);
  assert.match(styles, /\.pan-control::after/);
  assert.match(styles, /\.mixer-grid[^}]*justify-content: safe center/s);
  assert.match(styles, /--mixer-strip-width: 39px/);
  assert.match(styles, /--mixer-strip-max-width: 52px/);
  assert.match(styles, /\.mixer-channel[^}]*flex: 1 1 var\(--mixer-strip-max-width\)[^}]*max-width: var\(--mixer-strip-max-width\)[^}]*min-width: var\(--mixer-strip-width\)/s);
  assert.match(styles, /\.mixer-strip-core[^}]*grid-template-columns: 10px 12px[^}]*justify-content: center[^}]*gap: 3px/s);
  assert.match(styles, /\.pan-control[^}]*--pan-size: 22[^}]*justify-self: center/s);
  assert.match(styles, /\.mixer-buttons \.arm-control[^}]*grid-column: 1 \/ -1/s);
  assert.match(styles, /\.mixer-buttons \.mute-control, \.mixer-buttons \.solo-control[^}]*aspect-ratio: 1/s);
  assert.doesNotMatch(styles, /\.mixer-channel\.master[^}]*(?:margin-left|flex):/s);
  assert.match(styles, /\.mixer-channel[^}]*border-left: 2px solid var\(--channel-color\)/s);
  assert.match(app, /channel-\$\{kind\}/);
  assert.match(styles, /\.mixer-meter[^}]*position: absolute[^}]*clip-path: inset\(calc\(\(1 - var\(--level/s);
  assert.match(styles, /\.mixer-card\.mixer-half \{ grid-column: span var\(--mixer-half-span, 1\); \}/);
  assert.match(styles, /\.mixer-card\.mixer-quarter \{ grid-column: span 1; \}/);
  assert.doesNotMatch(styles, /appearance: slider-vertical/);
});

test("the status footer has a separate row outside the scrollable panels", async () => {
  const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
  const app = await readFile(new URL("./app.js", import.meta.url), "utf8");
  const styles = await readFile(new URL("../styles.css", import.meta.url), "utf8");
  assert.match(html, /<main class="panel-scroll"[^>]*>[\s\S]*<\/main>\s*<footer class="statusbar">/);
  assert.match(styles, /\.shell \{[^}]*height: 100dvh/s);
  assert.match(styles, /\.panel-scroll \{[^}]*min-height: 0;[^}]*overflow: auto/s);
  assert.match(styles, /\.statusbar \{[^}]*flex: 0 0 auto/s);
  assert.doesNotMatch(styles, /\.statusbar \{[^}]*position: (fixed|sticky)/s);
  assert.match(html, /<footer class="statusbar">[\s\S]*id="action-message" role="status" hidden><\/p>/);
  assert.match(app, /function showMessage\(text\) \{\s*const message = \$\("action-message"\)/);
});

test("bank mixer actions remain clickable while its header is draggable", async () => {
  const app = await readFile(new URL("./app.js", import.meta.url), "utf8");
  const styles = await readFile(new URL("../styles.css", import.meta.url), "utf8");
  assert.match(app, /class="module-actions"/);
  assert.match(app, /draggable="false" data-action="track"/);
  assert.match(app, /event\.target\.closest\("button, input, select, a"\)/);
  assert.match(app, /\[sections\[sourceIndex\], sections\[targetIndex\]\] = \[sections\[targetIndex\], sections\[sourceIndex\]\]/);
  assert.match(app, /renderSavedBanks\(state\.savedBanks\)/);
  assert.doesNotMatch(app, /insertBefore\(source, section\)/);
  assert.match(styles, /\.module-actions \{[^}]*display: flex;[^}]*flex-wrap: wrap;/);
});

test("saved bank removal uses a normal accessible hit target", async () => {
  const app = await readFile(new URL("./app.js", import.meta.url), "utf8");
  const styles = await readFile(new URL("../styles.css", import.meta.url), "utf8");
  assert.match(app, /button\.className = "saved-bank-remove";\s*button\.draggable = false;/);
  assert.match(app, /button\.setAttribute\("aria-label", label\);[^}]*button\.addEventListener\("click", remove\);/s);
  assert.match(styles, /\.saved-bank-header button \{[^}]*min-width: 24px[^}]*min-height: 24px[^}]*touch-action: manipulation/s);
});

test("settings close on any pointer press outside the menu or toggle", async () => {
  const app = await readFile(new URL("./app.js", import.meta.url), "utf8");
  assert.match(app, /document\.addEventListener\("pointerdown"/);
  assert.match(app, /closest\("#settings-menu, #settings-toggle"\)/);
  assert.doesNotMatch(app, /closest\("\.top-actions"\)/);
  assert.match(app, /contentDocument\?\.addEventListener\("pointerdown", \(\) => \{\s*closeSettings\(\);\s*closePanelPicker\(\);/);
});

test("empty saved banks stay out of the interface and startup state is not treated as live", async () => {
  const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
  const app = await readFile(new URL("./app.js", import.meta.url), "utf8");
  const styles = await readFile(new URL("../styles.css", import.meta.url), "utf8");
  assert.doesNotMatch(html, /Save the current Remote Controls/);
  assert.doesNotMatch(app, /Save the current Remote Controls/);
  assert.match(app, /panel\.hidden = !match && !pinned\.length && !compactMixer/);
  assert.match(app, /live\.connected !== true/);
  assert.match(styles, /\.saved-banks-panel\[hidden\] \{ display: none; \}/);
});

test("the bridge survives partially populated Bitwig cursors", async () => {
  const extension = await readFile(
    new URL("../../bitwig-extension/src/com/chxrd/performancepanel/PerformancePanelExtension.java", import.meta.url),
    "utf8",
  );
  const savedBank = await readFile(
    new URL("../../bitwig-extension/src/com/chxrd/performancepanel/SavedRemoteBank.java", import.meta.url),
    "utf8",
  );
  assert.match(extension, /private void refreshState\(\)/);
  assert.match(extension, /catch \(final RuntimeException error\)/);
  assert.match(extension, /selectedTrackColor == null \? ""/);
  assert.match(savedBank, /color == null \? "" : color\.toHex\(\)/);
});

test("navigation filters include master without coupling it to the mixer", async () => {
  const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
  const app = await readFile(new URL("./app.js", import.meta.url), "utf8");
  const extension = await readFile(
    new URL("../../bitwig-extension/src/com/chxrd/performancepanel/PerformancePanelExtension.java", import.meta.url),
    "utf8",
  );
  const styles = await readFile(new URL("../styles.css", import.meta.url), "utf8");
  assert.ok(html.indexOf('id="panel-title-setting"') > html.indexOf('id="mixer-width"'));
  assert.match(html, /id="include-master-track"[^>]*checked/);
  assert.match(app, /pendingSettings\.set\("includeMasterTrack", value\)/);
  assert.match(extension, /case MASTER -> includeMasterTrack\.get\(\)/);
  assert.doesNotMatch(extension, /includeMasterTrack[^\n]*mixerChannels/);
  assert.ok(html.indexOf('id="panel-subtitle-setting"') > html.indexOf('id="panel-title-setting"'));
  assert.match(styles, /\.setting-row\.text-setting \{ cursor: default; \}/);
  assert.doesNotMatch(styles, /\.setting-row\.text-setting \{ display: grid/);
});

test("saved remote pages scale to 32 without serializing idle slots", async () => {
  const app = await readFile(new URL("./app.js", import.meta.url), "utf8");
  const extension = await readFile(
    new URL("../../bitwig-extension/src/com/chxrd/performancepanel/PerformancePanelExtension.java", import.meta.url),
    "utf8",
  );
  const savedBank = await readFile(
    new URL("../../bitwig-extension/src/com/chxrd/performancepanel/SavedRemoteBank.java", import.meta.url),
    "utf8",
  );
  assert.match(extension, /SAVED_BANK_COUNT = 32/);
  assert.match(extension, /if \(!bank\.isPinned\(\)\) continue/);
  assert.match(extension, /if \(!channel\.isPinned\(\)\) continue/);
  assert.match(extension, /savedBankCapacity/);
  assert.match(savedBank, /PAGE_STACK_COUNT = 1/);
  assert.match(app, /SAVED_BANK_CAPACITY = 32/);
  assert.match(app, /All \$\{capacity\} saved page slots are in use/);
  assert.match(app, /updateSavedBankValues\(pinned\)/);
  assert.match(extension, /public void flush\(\) \{\s*\/\/ Browser state and queued commands are serviced by bridgeTick\./s);
  assert.match(extension, /scheduleTask\(this::bridgeTick, 50\)/);
  assert.match(extension, /if \(server\.consumeStateRequest\(\)\) refreshState\(\)/);
});

test("the bundled Bitwig font pairing is local and licensed", async () => {
  const styles = await readFile(new URL("../styles.css", import.meta.url), "utf8");
  assert.match(styles, /font-family: "Lato"/);
  assert.match(styles, /font-family: "Source Code Pro"/);
  for (const file of [
    "Lato-Regular.ttf",
    "Lato-Medium.ttf",
    "Lato-Semibold.ttf",
    "SourceCodePro-Regular.ttf",
    "LICENSE.txt",
    "OFL.txt",
  ]) {
    await access(new URL(`../fonts/${file}`, import.meta.url));
  }
});

test("saved banks use contained responsive headers and optional project track colors", async () => {
  const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
  const app = await readFile(new URL("./app.js", import.meta.url), "utf8");
  const styles = await readFile(new URL("../styles.css", import.meta.url), "utf8");
  const extension = await readFile(
    new URL("../../bitwig-extension/src/com/chxrd/performancepanel/PerformancePanelExtension.java", import.meta.url),
    "utf8",
  );
  const savedBank = await readFile(
    new URL("../../bitwig-extension/src/com/chxrd/performancepanel/SavedRemoteBank.java", import.meta.url),
    "utf8",
  );
  assert.match(html, /id="use-track-color"/);
  assert.doesNotMatch(html, /<small>/);
  assert.match(app, /set-use-track-color/);
  assert.match(app, /setProperty\("--track-accent", bank\.trackColor\)/);
  assert.match(app, /setProperty\("--track-accent", trackAccent\)/);
  assert.match(app, /makePageHeader\(/);
  assert.match(styles, /\.saved-banks,\s*#project-faceplate:not\(\[hidden\]\) \{[^}]*gap: 6px/s);
  assert.match(styles, /\.saved-bank \{[^}]*overflow: hidden/s);
  assert.match(styles, /\.page-card-title span \{[^}]*text-overflow: ellipsis/);
  assert.match(extension, /getDocumentState\(\)\.getBooleanSetting\(\s*"Use Track Color"/s);
  assert.match(extension, /field\(json, "trackColor", selectedTrackColor == null \? "" : selectedTrackColor\.toHex\(\)\)/);
  assert.match(savedBank, /track\.color\(\)/);
});


test("panel references follow pins across slot changes but reject ambiguity and mapping changes", async () => {
  const { matchPage, pageReference } = await import("./panel-library.mjs");
  const bank = { pinned: true, exists: true, index: 2, trackPath: "Project / Joop", device: "JOOP", page: "ENV 1 & 2",
    remotes: [{ index: 0, name: "Attack", exists: true, value: 0.1 }] };
  const reference = pageReference(bank);
  const moved = { ...bank, index: 9, trackColor: "#9549cb", remotes: [{ ...bank.remotes[0], value: 0.7 }] };
  assert.equal(matchPage(reference, []), null);
  assert.equal(matchPage(reference, [{ ...moved, pinned: false }]), null);
  assert.equal(matchPage(reference, [moved]), moved);
  assert.equal(matchPage(reference, [bank, moved]), null);
  assert.equal(matchPage(reference, [{ ...bank, pinToken: "a" }, { ...moved, pinToken: "a" }])?.index, bank.index);
  assert.equal(matchPage(reference, [{ ...bank, pinToken: "a" }, { ...moved, pinToken: "b" }]), null);
  assert.equal(matchPage(reference, [{ ...bank, remotes: [{ ...bank.remotes[0], name: "Cutoff" }] }]), null);
});

test("adding a reusable section groups the existing page, preserves its skin, and keeps other pages", async () => {
  const { addSection, pageReference, readLibrary, writeLibrary } = await import("./panel-library.mjs");
  const env = pageReference({ track: "Joop", device: "JOOP", page: "ENV 1 & 2" });
  const lfo = { ...env, page: "LFO/MOD" };
  const section = { name: "Envelope", skin: "BW-Roids", pages: [env] };
  const panel = { name: "Synths", skin: "BW-Default", groups: [{ name: "Pinned pages", pages: [env, lfo] }] };
  const composed = addSection(panel, section);
  assert.deepEqual(composed.groups, [{ name: "Pinned pages", pages: [lfo] }, section]);
  const modulation = { name: "Modulation", pages: [lfo] };
  assert.deepEqual([section, modulation].reduce(addSection, panel).groups, [section, modulation]);
  assert.deepEqual(panel.groups[0].pages, [env, lfo]);
  const entries = new Map();
  const storage = { getItem: key => entries.get(key), setItem: (key, value) => entries.set(key, value) };
  writeLibrary(storage, { skin: "BW-Default", sections: [section], panels: [composed] });
  assert.deepEqual(readLibrary(storage).sections, [section]);
  assert.deepEqual(readLibrary(storage).panels, [composed]);
});

test("skin IDs migrate old names and preserve the library for unavailable skins", async () => {
  const { readLibrary } = await import("./panel-library.mjs");
  const { skins } = await import("../skins/catalog.mjs");
  assert.deepEqual(skins.map(({ label }) => label), [
    "BW-Default", "Airy", "BPP Onda", "CH-101", "Joop", "June-10", "Mügi", "Pozitron", "Roids", "Sorda",
  ]);
  const saved = { panels: [{ name: "Studio" }], sections: [{ name: "Drums" }] };
  for (const [previous, skin] of [
    ["BW-Default", "bw-default"], ["BW-Roids", "bw-roids"], ["Roids", "bw-roids"],
    ["Warm Analog", "mugi"], ["Mügi", "mugi"], ["mugi", "mugi"],
    ["Removed Skin", "bw-default"],
  ]) {
    const storage = { getItem: () => JSON.stringify({ ...saved, skin: previous }) };
    assert.deepEqual(readLibrary(storage), { ...saved, skin });
  }
});

test("preset files round-trip layout and page references without local IDs or parameter values", async () => {
  const { readPreset, writePreset } = await import("./panel-library.mjs");
  const file = (kind, preset) => readPreset(writePreset(kind, preset)).preset;
  const page = { track: "Bass", device: "HW Instrument", page: "Tone", controls: [[0, "Cutoff"]], value: 0.8 };
  const section = { id: "local-section", name: "SH-101", skin: "BW-Roids", pages: [page] };
  const panel = { id: "local-panel", name: "Studio", skin: "BW-Roids",
    layout: { panelTitle: "Studio", showMixer: true, bankView: "compact", showRemoteControls: false, remoteControlsPosition: "bottom" },
    groups: [section] };
  const saved = file("panel", panel);
  assert.deepEqual(saved.layout, panel.layout);
  assert.equal(saved.id, undefined);
  assert.equal(saved.skin, undefined);
  assert.equal(saved.groups[0].skin, undefined);
  assert.deepEqual(saved.groups[0].pages[0], { track: "Bass", device: "HW Instrument", page: "Tone", controls: [[0, "Cutoff"]] });
  assert.deepEqual(file("section", section).pages, saved.groups[0].pages);
  assert.equal(file("section", section).layout, undefined);
  assert.throws(() => readPreset(writePreset("panel", panel).replace('"version": 1', '"version": 2')));
  assert.throws(() => writePreset("section", { ...section, pages: [{ ...page, controls: [[8, "Cutoff"]] }] }));
});

test("a missing slot can be replaced or removed without changing the original preset", async () => {
  const { editPanelPages, pageKey } = await import("./panel-library.mjs");
  const page = { track: "Bass", device: "HW Instrument", page: "Tone", controls: [[0, "Cutoff"]] };
  const replacement = { ...page, track: "New Bass" };
  const panel = { groups: [{ name: "Bass", pages: [page] }, { name: "Other", pages: [replacement] }],
    controlStyles: { [pageKey(page)]: { 0: "knob" } } };
  const edited = editPanelPages(panel, 0, 0, replacement);
  assert.deepEqual(edited.groups[0].pages, [replacement]);
  assert.deepEqual(edited.controlStyles, {});
  assert.deepEqual(editPanelPages(edited, 0, 0).groups, [panel.groups[1]]);
  assert.deepEqual(panel.groups[0].pages, [page]);
});

test("preset page swaps work within and across sections without changing the saved preset", async () => {
  const { readPreset, swapPanelPages, writePreset } = await import("./panel-library.mjs");
  const page = track => ({ track, device: "Device", page: "Main", controls: [] });
  const bass = page("Bass");
  const drums = page("Drums");
  const synth = page("Synth");
  const panel = { name: "Studio", layout: {}, groups: [
    { name: "", pages: [bass, drums] }, { name: "Synths", pages: [synth] },
  ] };
  const local = swapPanelPages(panel, "0:0", "0:1");
  assert.deepEqual(local.groups[0].pages, [drums, bass]);
  const across = swapPanelPages(local, "0:1", "1:0");
  assert.deepEqual(across.groups.map(group => group.pages), [[drums, synth], [bass]]);
  assert.deepEqual(panel.groups[0].pages, [bass, drums]);
  assert.deepEqual(readPreset(writePreset("panel", across)).preset.groups, across.groups);
  assert.equal(swapPanelPages(panel, "bad", "0:0"), panel);
});

test("BW-Roids builds arbitrary pages from their names and original slots", async () => {
  const { genericFaceplate } = await import("../roids/skins.mjs");
  const skin = genericFaceplate([
    { device: "Drum Machine", page: "Kick", controls: [[1, "Pitch"], [6, "Level"]] },
    { device: "Drum Machine", page: "Snare", controls: [[2, "Decay"], [7, "Tone"]] },
  ]);
  assert.equal(skin.title, "Drum Machine");
  assert.deepEqual(skin.sections[0].rows[0].slots, [1, 6]);
  assert.deepEqual(skin.sections[0].rows[0].faders, [6]);
  assert.deepEqual(skin.sections[1].rows[0].faders, [2]);
});

test("BW-Roids keeps up to 25 selector positions in the remote tile", async () => {
  const { keypadCapacity, keypadColumns } = await import("../roids/skins.mjs");
  const faceplate = await readFile(new URL("../roids/panel.mjs", import.meta.url), "utf8");
  assert.equal(keypadCapacity, 25);
  assert.deepEqual([2, 3, 4, 5, 9, 16, 17, 25].map(keypadColumns), [2, 3, 2, 3, 3, 4, 5, 5]);
  for (let count = 2; count <= keypadCapacity; count++) {
    const columns = keypadColumns(count);
    assert.ok(Math.ceil(count / columns) <= columns && columns <= 5);
  }
  assert.match(faceplate, /switches\.toggleAttribute\("data-keypad", !toggle\)/);
  assert.match(faceplate, /!control\.styleOverride && steps >= 3 && steps <= keypadCapacity/);
  assert.match(faceplate, /!embedded \|\| input\.disabled \|\| control\.toggle/);
  assert.match(faceplate, /cell\.append\(caption, holder, switches, readout\)/);
});

test("control styles distinguish repeated labels by slot and follow saved section pages", async () => {
  const { addSection, pageKey, stylesForPages, withControlStyle } = await import("./panel-library.mjs");
  const snare = { track: "Drums", device: "Drum Machine", page: "Snare", controls: [[5, "Release"], [6, "Release"]] };
  const kick = { ...snare, page: "Kick" };
  const snareKey = pageKey(snare);
  const kickKey = pageKey(kick);
  const snareStyle = withControlStyle(undefined, snareKey, 6, "knob");
  const styles = withControlStyle(snareStyle, kickKey, 6, "fader");
  assert.deepEqual(styles[snareKey], { 6: "knob" });
  const section = { name: "Snare", pages: [snare], controlStyles: stylesForPages(styles, [snare]) };
  assert.deepEqual(section.controlStyles, snareStyle);
  const panel = { groups: [{ name: "Kick", pages: [kick] }], controlStyles: { [kickKey]: { 6: "fader" } } };
  assert.deepEqual(addSection(panel, section).controlStyles, styles);
  assert.deepEqual(withControlStyle(styles, snareKey, 6, "auto"), panel.controlStyles);
  assert.deepEqual(styles[snareKey], { 6: "knob" });
});

test("BW-Roids lays out live remotes from the selected track, device, page, and original slots", async () => {
  const { genericFaceplate, liveFaceplateSource } = await import("../roids/skins.mjs");
  const selected = { source: "device", track: "303-bass", trackIndex: 2, device: "Filter+", deviceIndex: 3, page: "Filter+", pageIndex: 1 };
  const remotes = [{ index: 0, name: "Wave", exists: true }, { index: 2, name: "Wet Gain", exists: true }];
  const live = liveFaceplateSource({ selected, remotePages: [{ offset: 0, available: true, remotes }] });
  assert.deepEqual(live.scope, ["device", "Filter+", 1, "303-bass", 2, "Filter+", 3]);
  const skin = genericFaceplate([{ page: selected.page, controls: live.controls }]);
  assert.deepEqual(skin.sections[0].rows[0].slots, [0, 2]);
  assert.deepEqual(skin.sections[0].rows[0].faders, [2]);
  assert.deepEqual(liveFaceplateSource({ selected, remotes, remotePages: [{ offset: 0, available: false }] }).controls, []);
});

test("live and pinned pages share styles, preserving an existing pinned choice during migration", async () => {
  const { devicePageStyleKey, livePageStyleKeys, migrateLivePageStyles, pageKey, pageReference } = await import("./panel-library.mjs");
  const a = { track: "Synth", trackPath: "Project / A / Synth", device: "Selector", page: "Perform",
    pinned: true, exists: true, pinToken: "track-a:0:1:Selector",
    remotes: [{ index: 0, name: "Index" }, { index: 1, name: "Type" }] };
  const b = { ...a, trackPath: "Project / B / Synth", pinToken: "track-b:0:1:Selector" };
  const ref = pageReference(a);
  const view = { scope: ["device", "Perform", 1, "Synth", 1, "Selector", 1], controls: ref.controls };
  const selected = { ...a, source: "device" };
  const keys = livePageStyleKeys({ selected, savedBanks: [a, b] }, view);
  assert.equal(keys.key, pageKey(ref));
  assert.equal(livePageStyleKeys({ selected: { ...selected, trackPath: undefined }, savedBanks: [b, a] }, view).key, keys.key);
  assert.equal(livePageStyleKeys({ selected, savedBanks: [] }, view).key, keys.key);
  assert.notEqual(livePageStyleKeys({ selected: { ...b, source: "device" } }, view).key, keys.key);
  const twin = { ...a, pinToken: "track-a:1:1:Selector" };
  const ambiguous = [a, twin];
  const scopedA = devicePageStyleKey(ref, a.pinToken, ambiguous);
  const scopedTwin = devicePageStyleKey(ref, twin.pinToken, ambiguous);
  assert.notEqual(scopedA, scopedTwin);
  assert.equal(livePageStyleKeys({ selected, savedBanks: ambiguous }, view).key, scopedA);
  assert.equal(livePageStyleKeys({ selected: { ...selected, pinToken: twin.pinToken }, savedBanks: ambiguous }, view).key, scopedTwin);
  assert.equal(livePageStyleKeys({ selected: { ...selected, source: "project" } }, view).key, keys.legacyKey);
  const existing = { [keys.key]: { 0: "knob" }, [keys.legacyKey]: { 0: "fader", 1: "knob" } };
  assert.deepEqual(migrateLivePageStyles(existing, keys), { [keys.key]: { 0: "knob", 1: "knob" } });
});

test("a live project pin resolves by its own bank even when portable references are identical", async () => {
  const { pageReference, matchPage, resolvePinnedPage } = await import("./panel-library.mjs");
  const a = { index: 0, track: "Synth", device: "Selector", page: "Perform", pinned: true, exists: true,
    remotes: [{ index: 0, name: "Index" }] };
  const b = { ...a, index: 3 };
  const banks = [a, b];
  const reference = pageReference(a);
  assert.equal(matchPage(reference, banks), null);
  assert.equal(resolvePinnedPage(reference, banks, [0, ""]), a);
  assert.equal(resolvePinnedPage(reference, banks, [3, ""]), b);
  assert.equal(resolvePinnedPage(reference, [{ ...b, pinToken: "new" }], [3, "old"]), null);
  assert.equal(resolvePinnedPage(reference, [{ ...b, page: "Renamed" }], [3, ""]), null);
});
