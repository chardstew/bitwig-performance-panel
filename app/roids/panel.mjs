import { applySkin, controlStyleForSkin, skinById } from "../skins/catalog.mjs";
import { genericFaceplate, joop, keypadCapacity, keypadColumns, liveFaceplateSource, resolveControl, resolveSkin } from "./skins.mjs";
import { matchPage, pageTitleParts, remoteWriteToken, resolvePinnedPage, trackPathParts } from "../src/panel-library.mjs";
import { inferControlKind } from "../src/control-kind.mjs";
import { createWriteQueue } from "./write-queue.mjs";
import { bridgeOrigin, pairedClient } from "../src/device-pairing.mjs";

import { suppressDragMenu, touchTuning } from "../src/touch-menu.mjs";

const bridge = `${bridgeOrigin}/v1`;
const options = new URLSearchParams(location.search);
const embedded = options.has("embed");
const requestedSkin = embedded && skinById(options.get("skin"));
const hardwareSkin = requestedSkin?.renderer === "hardware" ? requestedSkin : skinById("bw-roids");
const requestedTrack = options.get("track");
const references = JSON.parse(options.get("pages") ?? "null");
const pins = JSON.parse(options.get("pins") ?? "null");
const liveScope = options.get("live-scope");
const controlsOnly = options.has("controls-only");
const compactPinned = pairedClient && embedded && liveScope === null && options.get("layout") === "compact";
const controlStyles = JSON.parse(options.get("control-styles") ?? "{}");
const skin = references ? genericFaceplate(references) : joop;
const faceplate = document.querySelector(".faceplate");
const status = document.querySelector("#status");
const target = document.querySelector("#target");
const controls = [];
const pageButtons = new Map();
const pageTitles = references && pageTitleParts(references);
const demo = !embedded && options.has("demo");
let match = null;
let sessionTarget = null;
let commandError = "";
let generation = 0;
let update;
let liveReadyReported = false;
const writes = createWriteQueue(sendValue);

const demoValues = {
  "LFO/MOD": [.22, 0, .07, .1, 0, .5, .07, 0],
  "VCO 1 & 2": [0, .5, 0, .79, 0, .5, .5, .79],
  "HPF/VCF": [0, .21, .14, 0, .36, .83, .29, .5],
  "ENV 1 & 2": [.08, .67, .22, .43, .19, .59, .81, .40],
  PERFORM: [.21, .14, 0, .5, .22, .5, .29, 0],
};

function element(tag, className, content) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (content) node.textContent = content;
  return node;
}

function setText(node, text) {
  if (node.textContent !== text) node.textContent = text;
}

function paint(control, remote) {
  const { cell, input, holder, switches, readout } = control;
  input.disabled = !remote;
  cell.toggleAttribute("data-unbound", !remote);
  if (!remote) {
    for (const button of switches.children) button.disabled = true;
    readout.hidden = false;
    readout.removeAttribute("title");
    setText(readout, "—");
    control.requested = null;
    cell.removeAttribute("data-pending");
    return;
  }
  const steps = Number(remote.steps) || 0;
  const toggle = inferControlKind(remote) === "toggle";
  control.toggle = toggle;
  const keypad = !compactPinned && !control.styleOverride && steps >= 3 && steps <= keypadCapacity;
  const keyed = toggle || keypad;
  switches.hidden = !keyed;
  holder.hidden = keyed;
  const step = String(toggle ? 1 : steps > 1 ? 1 / (steps - 1) : 0.001);
  if (input.step !== step) input.step = step;
  const value = Number(remote.value);
  const request = control.requested;
  if (request?.sentAt !== undefined) {
    if (Math.abs(request.value - value) <= .0011) {
      control.requested = null;
    } else if (performance.now() - request.sentAt > 650) {
      control.requested = null;
      commandError = "Bitwig did not confirm the edit";
    }
  }
  cell.toggleAttribute("data-pending", Boolean(control.requested));
  const position = control.requested?.value ?? value;
  const toggleLabel = position >= .5 ? "ON" : "OFF";
  const showToggleReadout = toggle && hardwareSkin.toggleReadout;
  if (!control.dragging) {
    if (Math.abs(Number(input.value) - position) > .0005) input.value = position;
    paintPosition(control, position);
  }
  if (keyed) {
    const count = toggle ? 1 : steps;
    const active = toggle ? Number(position >= .5) : Math.round(position * (steps - 1));
    if (switches.childElementCount !== count) {
      switches.toggleAttribute("data-keypad", !toggle);
      switches.toggleAttribute("data-dense", count > 9);
      if (!toggle) switches.style.setProperty("--keypad-columns", String(keypadColumns(count)));
      switches.replaceChildren(...Array.from({ length: count }, (_, index) => {
        const key = element("button", "", String(index + 1));
        key.type = "button";
        key.setAttribute("aria-label", toggle ? control.accessibleName : `${control.accessibleName}, position ${index + 1}`);
        key.addEventListener("click", () => {
          const current = control.requested?.value ?? Number(input.value);
          setValue(control, toggle ? Number(current < .5) : index / (steps - 1));
        });
        return key;
      }));
    }
    for (let index = 0; index < count; index++) {
      const key = switches.children[index];
      key.disabled = false;
      if (toggle) setText(key, showToggleReadout ? "" : toggleLabel);
      key.setAttribute("aria-pressed", (toggle ? active === 1 : index === active) ? "true" : "false");
    }
  }
  readout.hidden = toggle && !showToggleReadout && /^\s*(on|off)\s*$/i.test(remote.display);
  const display = remote.display ?? "";
  const readoutTitle = keypad ? display : "";
  if (readout.title !== readoutTitle) readout.title = readoutTitle;
  setText(readout, showToggleReadout ? toggleLabel : display);
  if (input.getAttribute("aria-valuetext") !== remote.display) input.setAttribute("aria-valuetext", remote.display);
}

function renderStatus() {
  setText(status, demo ? "Demo · local controls" : commandError ||
    (match ? "Bitwig connected" : "Waiting for matching pinned pages"));
  const displayPath = trackPathParts(match?.target ?? requestedTrack ?? skin.title);
  setText(target, demo ? "Demo instrument" : displayPath.join(" › "));
  const accent = match?.useTrackColor && [...match.pages.values()].find(Boolean)?.trackColor;
  const hasTrackColor = typeof accent === "string" && /^#[0-9a-f]{6}$/i.test(accent);
  faceplate.toggleAttribute("data-track-color", hasTrackColor);
  if (hasTrackColor) faceplate.style.setProperty("--track-accent", accent);
  else faceplate.style.removeProperty("--track-accent");
  status.toggleAttribute("data-live", !demo && Boolean(match) && !commandError);
}

async function getState() {
  const response = await fetch(`${bridge}/state`, { cache: "no-store", signal: AbortSignal.timeout(1500) });
  if (!response.ok) throw new Error(`BPP returned ${response.status}`);
  return response.json();
}

function matchState(state) {
  const banks = state.savedBanks ?? [];
  if (!state.connected) return null;
  const useTrackColor = options.has("track-colors")
    ? options.get("track-colors") === "true" : state.settings?.useTrackColor === true;
  if (liveScope !== null) {
    const { scope, remotes, controls } = liveFaceplateSource(state);
    if (JSON.stringify(scope) !== liveScope || JSON.stringify(controls) !== JSON.stringify(references[0]?.controls)) return null;
    const trackColor = state.selected?.source === "project" ? undefined : state.selected?.trackColor;
    const pinToken = remoteWriteToken(state.selected);
    return { target: requestedTrack, pages: new Map([["0", { index: null, remotes, trackColor, pinToken }]]), useTrackColor };
  }
  if (references) {
    const pages = references.map((reference, index) => pins
      ? resolvePinnedPage(reference, banks, pins[index]) : matchPage(reference, banks));
    return pages.some(Boolean) ? { target: requestedTrack, pages: new Map(pages.map((bank, index) => [String(index), bank])), useTrackColor, pageJump: state.pageJump } : null;
  }
  const candidate = resolveSkin(joop, requestedTrack ? banks.filter(bank => bank.trackPath === requestedTrack) : banks);
  if (!candidate || (sessionTarget && sessionTarget !== candidate.target)) return null;
  return { ...candidate, useTrackColor, pageJump: state.pageJump };
}

function refreshControls() {
  for (const control of controls) {
    const remote = demo ? control.demoRemote : resolveControl(match, control.page, control.slot, control.name)?.remote;
    paint(control, remote);
  }
  for (const [page, { button, remove }] of pageButtons) {
    const bank = match?.pages.get(page);
    button.disabled = !match?.pageJump || !bank?.pinToken ||
      document.documentElement.hasAttribute("data-navigator-hidden");
    remove.disabled = !bank?.pinned;
    const title = pageTitles?.[Number(page)] ?? (bank && pageTitleParts([{
      track: bank.trackPath || bank.track, device: bank.device, page: bank.page,
    }])[0]);
    const context = button.querySelector(".page-jump-context");
    const trackLabel = context.querySelector(".page-context-track");
    const deviceLabel = context.querySelector(".page-context-device");
    setText(trackLabel, title?.trackLabel ?? "");
    setText(deviceLabel, title?.deviceLabel ?? "");
    context.hidden = !title?.context;
    deviceLabel.hidden = !title?.deviceLabel;
    const action = button.disabled ? "Drag to reorder" : "Click to show in Remote Controls · Drag to reorder";
    const detail = title?.detail || button.querySelector(".page-jump-name").textContent;
    button.parentElement.title = `${detail} · ${action}`;
    button.setAttribute("aria-description", detail);
  }
  renderStatus();
}

function setValue(control, value) {
  if (demo) {
    control.demoRemote.value = value;
    control.demoRemote.display = control.demoValues?.[Math.round(value * (control.demoValues.length - 1))] ?? `${Math.round(value * 100)}%`;
    refreshControls();
    return;
  }

  const binding = resolveControl(match, control.page, control.slot, control.name);
  if (!binding || value === control.requested?.value ||
    (!control.requested && Math.abs(value - binding.remote.value) < .0005)) return;
  const request = { value, bank: binding.bank, token: match.pages.get(control.page)?.pinToken, generation };
  if (!control.requested) control.cell.setAttribute("data-pending", "");
  control.requested = request;
  writes.add(control, request);
  if (commandError) {
    commandError = "";
    renderStatus();
  }
}

async function sendValue(control, request) {
  try {
    const current = embedded ? match : matchState(await getState());
    if (request.generation !== generation || !control.requested) return;
    const checked = resolveControl(current, control.page, control.slot, control.name);
    if (!checked || checked.bank !== request.bank ||
        current.pages.get(control.page)?.pinToken !== request.token) throw new Error("Binding changed");
    const query = new URLSearchParams({
      action: checked.bank === null ? "set-remote" : "set-bank-remote",
      page: 0, index: control.slot, value: request.value,
    });
    if (checked.bank !== null) query.set("bank", checked.bank);
    if (request.token) query.set("text", request.token);
    const response = await fetch(`${bridge}/command?${query}`, { method: "POST", signal: AbortSignal.timeout(1500) });
    if (!response.ok) throw new Error(`BPP returned ${response.status}`);
    request.sentAt = performance.now();
  } catch {
    if (request.generation !== generation) return;
    if (control.requested === request) control.requested = null;
    commandError = "Control update failed";
  }
}

function paintPosition(control, value) {
  if (control.paintedPosition === value) return;
  control.paintedPosition = value;
  const { face, holder } = control;
  if (face) {
    face.style.setProperty("--angle", `${value * 270 - 135}deg`);
    face.style.setProperty("--sweep", `${value * 270}deg`);
  } else {
    holder.style.setProperty("--fader-value", value);
  }
}

function registerDrag(control) {
  const { input } = control;
  let gesture;
  let touchLiftedAt;
  control.suppressDragMenu = event => suppressDragMenu(event, gesture?.touch === true && gesture.started, touchLiftedAt);
  if (pairedClient) {
    input.addEventListener("touchstart", event => {
      if (!input.disabled && event.cancelable) event.preventDefault();
    }, { passive: false });
  }
  input.addEventListener("pointerdown", event => {
    if (event.button !== 0 || gesture) return;
    touchLiftedAt = undefined;
    const touch = event.pointerType === "touch";
    const directTouch = touch || event.pointerType === "pen";
    if (!control.face && !directTouch) {
      control.dragging = true;
      return;
    }
    event.preventDefault();
    if (!directTouch) input.focus({ preventScroll: true });
    input.setPointerCapture(event.pointerId);
    gesture = { id: event.pointerId, y: event.clientY, value: Number(input.value), started: !directTouch, touch, tuning: touch ? touchTuning() : null };
    control.dragging = true;
  });
  input.addEventListener("pointermove", event => {
    if (event.pointerId !== gesture?.id) return;
    let delta = gesture.y - event.clientY;
    if (!gesture.started) {
      const tolerance = gesture.tuning?.tolerance ?? 4;
      if (Math.abs(delta) <= tolerance) return;
      gesture.started = true;
      if (gesture.touch) control.cell.setAttribute("data-touch-dragging", "");
      delta -= Math.sign(delta) * tolerance;
    }
    const sensitivity = control.face ? (event.shiftKey ? 780 : 155) : Math.max(60, input.offsetHeight);
    gesture.value = Math.min(1, Math.max(0, gesture.value + delta * (gesture.tuning?.speed ?? 100) / (100 * sensitivity)));
    gesture.y = event.clientY;
    input.value = gesture.value;
    const value = Number(input.value);
    paintPosition(control, value);
    setValue(control, value);
  });
  const clearGesture = event => {
    touchLiftedAt = gesture?.touch && gesture.started ? event?.timeStamp : touchLiftedAt;
    control.cell.removeAttribute("data-touch-dragging");
    gesture = null;
    control.dragging = false;
  };
  control.cancelGesture = clearGesture;
  for (const eventName of ["pointerup", "pointercancel", "lostpointercapture"]) {
    input.addEventListener(eventName, event => {
      if (gesture && event.pointerId !== gesture.id) return;
      clearGesture(event);
    });
  }
  if (!control.face) input.addEventListener("blur", clearGesture);
}

function buildControl(section, row, name, slot, style = "auto") {
  const cell = element("div", "control");
  if (row.emphasis?.includes(slot)) cell.dataset.emphasis = "";
  const caption = element("span", "label", row.labels?.[name] ?? name);
  const dial = hardwareSkin.knobsOnly || style === "knob" ||
    (style !== "fader" && row.kind === "dial" && !row.faders?.includes(slot));
  const holder = element("div", dial ? "dial" : "slide");
  const face = dial ? element("span", "dial-face") : null;
  if (face) {
    face.append(element("span", "dial-arc"), element("span", "dial-cap"));
    holder.append(face);
  }
  const input = element("input", dial ? "" : "fader");
  input.type = "range";
  input.min = "0";
  input.max = "1";
  input.step = "0.001";
  const accessibleName = `${row.label ?? section.title} ${name}`;
  input.setAttribute("aria-label", accessibleName);
  const switches = element("div", "switch-bank");
  switches.hidden = true;
  switches.setAttribute("role", "group");
  switches.setAttribute("aria-label", accessibleName);
  const readout = element("output");
  readout.setAttribute("aria-live", "off");
  const demoOptions = { "LFO Wave": ["Triangle", "Position 2", "Position 3", "Teeth"], "Non-lin": ["Symmetric", "Position 2"] };
  const options = demoOptions[name];
  const value = demoValues[section.page]?.[slot] ?? 0;
  const demoRemote = { value, steps: options?.length ?? 0, display: options?.[0] ?? `${Math.round(value * 100)}%` };
  const control = { cell, input, holder, switches, styleOverride: style === "auto" ? undefined : style,
    face, readout, name, accessibleName, page: section.page, slot, section, row, demoRemote, demoValues: options };
  function openStyle(event, x, y) {
    if (!embedded || input.disabled || control.toggle) return;
    event.preventDefault();
    parent.postMessage({ type: "bpp-faceplate-style", page: section.page, slot, x, y }, location.origin);
  }
  cell.addEventListener("contextmenu", event => {
    if (embedded && !input.disabled && !control.toggle && control.suppressDragMenu(event)) {
      event.preventDefault();
      cell.dispatchEvent(new Event("bpp-touch-menu-suppressed", { bubbles: true }));
      return;
    }
    openStyle(event, event.clientX, event.clientY);
  });
  cell.addEventListener("keydown", event => {
    if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
    const rect = event.target.getBoundingClientRect();
    openStyle(event, rect.left, rect.bottom);
  });
  registerDrag(control);
  input.addEventListener("input", () => {
    const value = Number(input.value);
    paintPosition(control, value);
    setValue(control, value);
  });
  holder.append(input);
  cell.append(caption, holder, switches, readout);
  return control;
}

function registerPageHeader(heading, button, page) {
  const open = () => {
    if (!button.disabled) parent.postMessage({ type: "bpp-faceplate-open", page }, location.origin);
  };
  button.addEventListener("click", event => {
    if (event.detail === 0) open();
  });
  let start;
  const report = (type, event) => {
    parent.postMessage({ type, page, x: event.clientX, y: event.clientY }, location.origin);
  };
  const crossedThreshold = event => Math.hypot(event.clientX - start.x, event.clientY - start.y) >= 6;
  heading.addEventListener("pointerdown", event => {
    if (!event.isPrimary || event.button !== 0 || event.target.closest(".page-remove")) return;
    start = { id: event.pointerId, x: event.clientX, y: event.clientY, moved: false };
    heading.setPointerCapture(event.pointerId);
  });
  heading.addEventListener("pointermove", event => {
    if (start?.id !== event.pointerId || (!start.moved && !crossedThreshold(event))) return;
    start.moved = true;
    heading.dataset.draggingPage = "";
    report("bpp-faceplate-drag", event);
  });
  heading.addEventListener("pointerup", event => {
    if (start?.id !== event.pointerId) return;
    if (start.moved || crossedThreshold(event)) report("bpp-faceplate-reorder", event);
    else open();
    start = null;
    delete heading.dataset.draggingPage;
  });
  heading.addEventListener("lostpointercapture", event => {
    if (start?.moved) report("bpp-faceplate-drag-cancel", event);
    start = null;
    delete heading.dataset.draggingPage;
  });
}

function buildPanel() {
  document.title = liveScope === null ? skin.title : "Live Remote Controls";
  document.querySelector("#instrument").textContent = skin.title;
  const panel = document.querySelector("#sections");
  if (references) panel.style.setProperty("--page-count", String(skin.sections.length));
  panel.toggleAttribute("data-generic", Boolean(references));
  for (const section of skin.sections) {
    const container = element("section", section.performance ? "perform" : "");
    const heading = element("h2", "", section.title);
    if (embedded && liveScope === null && !controlsOnly) {
      const button = element("button", "page-jump");
      button.append(element("span", "page-jump-name", section.title));
      const contextLabel = element("span", "page-jump-context");
      contextLabel.hidden = true;
      contextLabel.append(element("span", "page-context-track"), element("span", "page-context-device"));
      button.append(contextLabel);
      button.type = "button";
      button.disabled = true;
      button.setAttribute("aria-label", `Show ${section.title} in Remote Controls`);
      const remove = element("button", "page-remove", "×");
      remove.type = "button";
      remove.disabled = true;
      const removeLabel = `Remove pinned page ${section.title}`;
      remove.setAttribute("aria-label", removeLabel);
      remove.title = removeLabel;
      remove.addEventListener("click", () => {
        parent.postMessage({ type: "bpp-faceplate-remove", page: section.page }, location.origin);
      });
      container.dataset.pinnedPage = section.page;
      registerPageHeader(heading, button, section.page);
      heading.replaceChildren(button, remove);
      pageButtons.set(section.page, { button, remove });
    }
    const rowContainer = controlsOnly ? element("div", "control-rows") : container;
    container.append(controlsOnly ? rowContainer : heading);
    const rows = liveScope !== null && !section.rows.length ? [{ controls: [] }] : section.rows;
    for (const row of rows) {
      const group = element("div", "row");
      if (row.label) group.append(element("div", "row-title", row.label));
      row.controls.forEach((name, index) => {
        const slot = row.slots?.[index] ?? index + (row.offset ?? 0);
        const style = controlStyleForSkin(hardwareSkin, controlStyles[section.page]?.[slot] ?? "auto");
        const control = buildControl(section, row, name, slot, style);
        controls.push(control);
        group.append(control.cell);
      });
      if (liveScope !== null || compactPinned) {
        for (let slot = row.controls.length; slot < 8; slot++) {
          const empty = element("div", "control");
          empty.setAttribute("aria-hidden", "true");
          group.append(empty);
        }
      }
      rowContainer.append(group);
    }
    panel.append(container);
  }
}

function receiveState(state, overrides) {
  const next = matchState(state);
  if (match && !next) {
    generation++;
    writes.clear();
    for (const control of controls) {
      control.requested = null;
      control.cancelGesture?.();
    }
  }
  match = next;
  if (match) sessionTarget ??= match.target;
  if (overrides) controls.forEach((control, index) => {
    const { section, row, name, page, slot } = control;
    const style = controlStyleForSkin(hardwareSkin, overrides[page]?.[slot] ?? "auto");
    if ((control.styleOverride ?? "auto") === style || control.dragging) return;
    const updated = buildControl(section, row, name, slot, style);
    control.cell.replaceWith(updated.cell);
    controls[index] = updated;
  });
  refreshControls();
  if (liveScope !== null && match && !liveReadyReported) {
    liveReadyReported = true;
    const height = Math.ceil(document.querySelector("main").getBoundingClientRect().height);
    parent.postMessage({ type: "bpp-live-ready", height }, location.origin);
  }
}

async function poll() {
  if (!demo) {
    const currentGeneration = generation;
    try {
      const state = await getState();
      if (currentGeneration === generation) receiveState(state);
    } catch {
      if (currentGeneration === generation) receiveState({ connected: false });
    }
  }
  const active = controls.some(control => control.dragging || control.requested);
  update = setTimeout(poll, active ? 75 : 230);
}

if (embedded) {
  const layout = options.get("layout");
  document.documentElement.dataset.bankLayout = layout === "grid" || layout === "compact" ? "rectangular" : "linear";
  document.documentElement.dataset.bankSize = layout === "compact" ? "small" : "medium";
  document.documentElement.dataset.embedded = "";
  if (pairedClient) document.documentElement.dataset.pairedClient = "";
  document.documentElement.toggleAttribute("data-live-strip", liveScope !== null);
  document.documentElement.toggleAttribute("data-controls-only", controlsOnly);
}
applySkin(document, hardwareSkin);
const sectionColor = Number(options.get("section-color") ?? NaN);
if (Number.isInteger(sectionColor) && sectionColor >= 0 && sectionColor < hardwareSkin.sectionColors) {
  faceplate.dataset.sectionColor = String(sectionColor);
}
buildPanel();
refreshControls();
if (embedded) {
  const sizeSource = document.querySelector(controlsOnly ? ".control-rows" : "main");
  if (sizeSource) {
    new ResizeObserver(([entry]) => {
      parent.postMessage({ type: "bpp-faceplate-size", height: Math.ceil(entry.borderBoxSize[0].blockSize) }, location.origin);
    }).observe(sizeSource, { box: "border-box" });
  }
  window.addEventListener("bpp-state", ({ detail }) => receiveState(detail.state, detail.overrides));
} else {
  void poll();
  window.addEventListener("pagehide", () => clearTimeout(update));
  window.addEventListener("pageshow", event => { if (event.persisted) void poll(); });
}
