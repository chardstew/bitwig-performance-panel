import { applySkin, controlStyleForSkin, defaultSkin, skinById, skins } from "../skins/catalog.mjs";
import { joop, liveFaceplateSource, resolveControl, resolveSkin } from "../roids/skins.mjs";
import { addSection, devicePageStyleKey, editPanelPages, libraryStorageKey, livePageStyleKeys, matchPage, maxPresetBytes, migrateLivePageStyles, pageKey, pageReference, pageTitleParts, readLibrary,
  readPreset, remoteWriteToken, resolvePage, stylesForPages, swapPanelPages, withControlStyle, writeLibrary, writePreset } from "./panel-library.mjs";
import { inferControlKind, normalizeControlValue } from "./control-kind.mjs";
import { HOTKEY_ACTIONS, defaultHotkeys, formatHotkey, hotkeyFromEvent } from "./hotkeys.mjs";
import { bridgeOrigin, pairedClient, setDeviceConnection, setupPairing } from "./device-pairing.mjs";

import { openTouchTest } from "./touch-test.mjs";
import { touchTuning } from "./touch-menu.mjs";

const BRIDGE = bridgeOrigin;
const POLL_MS = 100;
const BANK_VIEWS = new Set(["linear", "grid", "compact"]);
const SAVED_BANK_CAPACITY = 32;
const HOTKEY_STORAGE_KEY = "performance-panel-hotkeys-v1";
const PROJECT_LAYOUT_LABEL = "Live Project Layout";
const PROJECT_LAYOUT_HELP = "Follows the current Bitwig project’s pinned pages";
const compactToolbar = window.matchMedia("(max-width: 680px)");
const compactPairedToolbar = window.matchMedia("(max-width: 1050px)");
const DEFAULT_SECTION_ORDER = [
  "mixer",
  ...Array.from({ length: SAVED_BANK_CAPACITY }, (_, index) => `bank:${index}`),
].join(",");

const $ = (id) => document.getElementById(id);
for (const { id, label } of skins) $("panel-skin").add(new Option(label, id));
const clamp = (value) => Math.max(0, Math.min(1, Number(value) || 0));
const ordinal = (index, count) => index
  ? `[${index}${count ? `/${count}` : ""}]`
  : "[—]";
let state;
let online = false;
let pollTimer;
let polling = false;
let messageTimer;
const activeControls = new Set();
const controlsActive = prefix => [...activeControls].some(key => key.startsWith(prefix));
let library = readLibrary(localStorage);
let workingPanel = null;
const emptyProjectSections = { groups: [], controlStyles: {} };
let projectSections = emptyProjectSections;
let projectSectionsSession;
let projectSectionsText;
let skinSeeded = false;
let skinSelection;
let skinWrites = Promise.resolve();
let pendingProjectSections;
let selectedPanel = "";
let presetDialogMode;
let sectionFolderRequest;
let folderSections = [];
let sectionChoices = [];
let savingSectionFile = false;
let deletingSection = false;
const sectionPresetRoute = "/v1/section-presets";
let compositionKey = "";
let connectingPage = false;
let provisionalPageSlot;
const frameControls = new WeakMap();
let highlightedProjectPage;
let controlStyleTarget;
const activeComposition = () => workingPanel ?? projectSections;
const controlStyles = () => workingPanel ? (workingPanel.controlStyles ?? {})
  : { ...library.controlStyles, ...projectSections.controlStyles };
const visibleSkin = () => {
  const skin = skinSelection?.skin || state?.settings?.panelSkin || library.skin;
  return skinById(skin)?.id ?? defaultSkin.id;
};
const usesHardwareFaceplate = id => skinById(id)?.renderer === "hardware";
const layoutFields = {
  panelTitle: "panel-title-setting", panelSubtitle: "panel-subtitle-setting",
  showMixer: "show-mixer", mixerPosition: "mixer-placement", mixerWidth: "mixer-width",
  showRemoteControls: "show-remote-controls", remoteControlsPosition: "remote-controls-position",
  showTransportBar: "show-transport-bar", bankView: "bank-view", useTrackColor: "use-track-color",
};
let bankView = "linear";
let liveRenderKey = "";
let pendingPageJump;
let savedRenderKey = "";
let mixerRenderKey = "";
let currentMixerWidth = "full";
let currentMixerPosition = "mid";
let currentRemoteControlsPosition = "top";
let showMixer = false;
let showTransportBar = true;
let showRemoteControls = true;
let currentRemoteSource = "device";
const pendingSettings = new Map();
const pendingMixerButtons = new Map();
const pendingRemoteButtons = new Map();
const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
let hotkeys = loadHotkeys();
document.documentElement.dataset.bankLayout = "linear";
document.documentElement.dataset.bankSize = "large";

function loadHotkeys() {
  const defaults = defaultHotkeys();
  try {
    const saved = JSON.parse(localStorage.getItem(HOTKEY_STORAGE_KEY) || "{}");
    for (const action of HOTKEY_ACTIONS) {
      if (typeof saved[action.id] === "string") defaults[action.id] = saved[action.id];
    }
    if (typeof saved["pair-device"] !== "string" &&
        HOTKEY_ACTIONS.some(({ id }) => id !== "pair-device" && defaults[id] === defaults["pair-device"])) {
      defaults["pair-device"] = "";
    }
  } catch { /* Use defaults when browser storage is unavailable or invalid. */ }
  return defaults;
}

function saveHotkeys() {
  try { localStorage.setItem(HOTKEY_STORAGE_KEY, JSON.stringify(hotkeys)); } catch { /* Browser storage is optional. */ }
}

function settingValue(next, key, fallback) {
  if (workingPanel && key in workingPanel.layout) return workingPanel.layout[key];
  const liveValue = next.settings?.[key];
  if (pendingSettings.has(key)) {
    const pendingValue = pendingSettings.get(key);
    if (liveValue === pendingValue) pendingSettings.delete(key);
    else return pendingValue;
  }
  return liveValue ?? fallback;
}

const offlineState = () => ({
  connected: false,
  selected: {},
  transport: {},
  remotes: [],
  remotePages: [],
  savedBankCapacity: SAVED_BANK_CAPACITY,
  savedBanks: [],
  mixer: { channels: [] },
  settings: {},
});

async function getLiveState() {
  let connection = "unavailable";
  try {
    const response = await fetch(`${BRIDGE}/v1/state`, { cache: "no-store", signal: AbortSignal.timeout(1500) });
    if (response.status === 401) connection = "pairing";
    if (!response.ok) throw new Error(`Bridge returned ${response.status}`);
    const live = await response.json();
    if (live.connected !== true) throw new Error("Bridge is not ready");
    return live;
  } catch (error) {
    setDeviceConnection(connection);
    throw error;
  }
}

async function command(action, values = {}) {
  if (!online) {
    showMessage("Bitwig is offline.");
    return;
  }
  const query = new URLSearchParams({ action, ...values });
  const response = await fetch(`${BRIDGE}/v1/command?${query}`, { method: "POST" });
  if (!response.ok) throw new Error(`Command returned ${response.status}`);
}

function showMessage(text) {
  const message = $("action-message");
  message.hidden = false;
  message.textContent = text;
  clearTimeout(messageTimer);
  messageTimer = setTimeout(() => {
    message.hidden = true;
  }, 3200);
}

function setChecked(id, checked) {
  const input = $(id);
  if (input.checked !== checked) input.checked = checked;
}

function renderHeader(next) {
  const panelLabel = selectedPanel ? workingPanel.name : workingPanel ? "Unsaved Panel" : PROJECT_LAYOUT_LABEL;
  const panelValue = $("panel-picker-value");
  if (panelValue.textContent !== panelLabel) {
    panelValue.textContent = panelLabel;
  }
  const panelHelp = workingPanel ? panelLabel : PROJECT_LAYOUT_HELP;
  if ($("panel-picker").title !== panelHelp) $("panel-picker").title = panelHelp;
  const selection = next.selected || {};
  currentRemoteSource = selection.source === "project" ? "project" : "device";
  const useTrackColor = settingValue(next, "useTrackColor", false);
  const trackAccent = useTrackColor && currentRemoteSource === "device" ? selection.trackColor ?? "" : "";
  $("roids-chassis").style.setProperty("--roids-accent", trackAccent);
  const skin = visibleSkin();
  applySkin(document, skinById(skin));
  if ($("panel-skin").value !== skin) $("panel-skin").value = skin;
  const panelSubtitle = settingValue(next, "panelSubtitle", "BITWIG PERFORMANCE SURFACE");
  $("panel-subtitle").textContent = panelSubtitle;
  if (document.activeElement !== $("panel-subtitle-setting")) $("panel-subtitle-setting").value = panelSubtitle;
  $("track").textContent = selection.track || "—";
  $("device").textContent = selection.device || "—";
  $("page").textContent = selection.page || "—";
  $("track-count").textContent = ordinal(selection.trackIndex, selection.trackCount);
  $("device-count").textContent = ordinal(selection.deviceIndex, selection.deviceCount);
  $("page-count").textContent = ordinal(selection.pageIndex, selection.pageCount);
  renderRemoteSource(currentRemoteSource);
  setChecked("include-groups", settingValue(next, "includeGroups", true));
  setChecked("include-effect-tracks", settingValue(next, "includeEffectTracks", true));
  setChecked("include-master-track", settingValue(next, "includeMasterTrack", true));
  setChecked("use-track-color", useTrackColor);
  document.documentElement.toggleAttribute("data-mixer-track-colors", useTrackColor);
  showTransportBar = settingValue(next, "showTransportBar", true);
  setChecked("show-transport-bar", showTransportBar);
  showRemoteControls = settingValue(next, "showRemoteControls", true);
  setChecked("show-remote-controls", showRemoteControls);
  const controlBank = document.querySelector(".control-bank");
  controlBank.hidden = !showRemoteControls;
  layoutTransportBar();
  currentRemoteControlsPosition = settingValue(next, "remoteControlsPosition", "top");
  $("remote-controls-position").value = currentRemoteControlsPosition;
  showMixer = settingValue(next, "showMixer", false);
  currentMixerWidth = settingValue(next, "mixerWidth", "full");
  currentMixerPosition = settingValue(next, "mixerPosition", "mid");
  setChecked("show-mixer", showMixer);
  setChecked("exclusive-solo", settingValue(next, "exclusiveSolo", false));
  $("mixer-placement").value = currentMixerPosition;
  $("mixer-width").value = currentMixerWidth;
  controlBank.style.setProperty("--track-accent", trackAccent);
  const legacyView = next.settings?.bankLayout === "rectangular"
    ? next.settings?.bankSize === "small" ? "compact" : "grid"
    : "linear";
  const requestedView = settingValue(next, "bankView", legacyView);
  bankView = BANK_VIEWS.has(requestedView) ? requestedView : legacyView;
  document.documentElement.dataset.bankLayout = bankView === "linear" ? "linear" : "rectangular";
  document.documentElement.dataset.bankSize = bankView === "linear"
    ? "large"
    : bankView === "grid" ? "medium" : "small";
  $("bank-view").value = bankView;
  $("host").textContent = `${next.host?.product || "—"} ${next.host?.version || ""}`.trim();
  $("api").textContent = next.host?.api ?? "—";
  $("updated").textContent = new Date().toLocaleTimeString();

  const connection = online ? "● BITWIG CONNECTED" : "● OFFLINE";
  if ($("message").textContent !== connection) $("message").textContent = connection;
}

function renderRemoteSource(source) {
  const project = source === "project";
  $("source-device").setAttribute("aria-pressed", String(!project));
  $("source-project").setAttribute("aria-pressed", String(project));
  document.querySelectorAll(".device-context").forEach((element) => { element.hidden = project; });
  document.querySelector(".project-context").hidden = !project;
  updateAddPageAction();
}

function setRemoteSource(source) {
  const next = source === "project" ? "project" : "device";
  if (next === currentRemoteSource) return;
  currentRemoteSource = next;
  renderRemoteSource(next);
  liveRenderKey = "";
  command("set-remote-source", { value: next === "project" ? 1 : 0 });
}

function layoutTransportBar() {
  const topbar = document.querySelector(".topbar");
  const actions = document.querySelector(".top-actions");
  const statusbar = document.querySelector(".statusbar");
  const compactActions = $("paired-panel-actions");
  const selection = document.querySelector(".selection");
  const source = document.querySelector(".remote-source-switch");
  const actionParent = showTransportBar ? topbar : statusbar;
  if (actions.parentElement !== actionParent) {
    const focused = actions.contains(document.activeElement) ? document.activeElement : null;
    closePanelPicker();
    if (showTransportBar) compactActions.before(actions);
    else $("message").before(actions);
    focused?.focus({ preventScroll: true });
  }
  if (pairedClient) {
    const useCompactActions = showTransportBar && compactPairedToolbar.matches;
    compactActions.hidden = !useCompactActions;
    for (const id of ["panel-picker", "sections-open", "save-bank"]) {
      const button = $(id);
      if (useCompactActions) {
        if (button.parentElement !== compactActions) compactActions.append(button);
      } else if (button.parentElement !== actions) {
        $("settings-toggle").before(button);
      }
    }
  }
  topbar.classList.toggle("transport-hidden", !showTransportBar);
  if (pairedClient && compactToolbar.matches && showTransportBar && showRemoteControls) {
    if (source.parentElement !== compactActions) compactActions.prepend(source);
  } else if (compactToolbar.matches && showTransportBar && showRemoteControls) {
    if (source.parentElement !== actions) actions.prepend(source);
  } else if (compactToolbar.matches && !showTransportBar) {
    const page = selection.querySelector(".page-readout");
    if (source.nextElementSibling !== page) selection.insertBefore(source, page);
  } else if (selection.firstElementChild !== source) {
    selection.prepend(source);
  }
  updateAddPageAction();
}

function updateAddPageAction() {
  const saveButton = $("save-bank");
  const project = currentRemoteSource === "project";
  saveButton.disabled = project;
  saveButton.title = project
    ? "Project Remotes remain available in the Navigator"
    : "Pin the current Device Remote Controls page";
  const fullLabel = !compactToolbar.matches;
  $("save-bank-label").textContent = fullLabel ? "ADD REMOTE PAGE" : "PAGE";
  saveButton.setAttribute("aria-label", fullLabel ? "＋ ADD REMOTE PAGE" : "＋ PAGE");
}

function renderTransport(transport = {}) {
  $("transport-play").classList.toggle("active", transport.playing === true);
  $("transport-record").classList.toggle("active", transport.recording === true);
  $("transport-loop").classList.toggle("active", transport.loop === true);
  $("transport-metronome").classList.toggle("active", transport.metronome === true);
  if (document.activeElement !== $("transport-tempo")) {
    const tempo = Number(transport.tempo);
    $("transport-tempo").value = Number.isFinite(tempo) && tempo > 0 ? tempo.toFixed(2) : "";
  }
  $("transport-position").textContent = transport.position || "—";
  $("transport-signature").textContent = transport.timeSignature || "—";
}

function makeRemote(remote, {
  bank = null,
  page = 0,
  pageName = "",
  canWrite = () => true,
  skin = visibleSkin(),
} = {}) {
  const article = document.createElement("article");
  const value = normalizeControlValue(remote, remote.value);
  const kind = inferControlKind(remote);
  const controlKey = bank === null
    ? `live:${page}:${remote.index}` : `bank:${bank}:${page}:${remote.index}`;
  const token = bank === null ? remoteWriteToken(state?.selected)
    : state?.savedBanks?.find(item => item.index === bank)?.pinToken ?? "";
  const sendValue = (nextValue) => {
    if (!online || !canWrite()) return;
    const values = { page, index: remote.index, value: nextValue, ...(token && { text: token }) };
    if (bank === null) command("set-remote", values);
    else command("set-bank-remote", { ...values, bank });
  };
  article.className = `remote ${kind}`;
  article.dataset.appearance = skin;
  const fader = skin === "bw-roids" && kind === "continuous" &&
    (pageName === "ENV 1 & 2" || (pageName === "HPF/VCF" && remote.index < 3));
  article.classList.toggle("hardware-fader", fader);
  article.title = pageName;
  article.dataset.remoteIndex = String(remote.index);
  article.dataset.remotePage = String(page);
  article.dataset.controlKey = controlKey;
  const empty = remote.exists === false || (!remote.name && !remote.display);
  if (empty) {
    article.classList.add("empty");
    return article;
  }
  if (kind === "toggle") {
    const { value: on, pending } = skin === "bw-roids" ? { value: value >= 0.5, pending: false } : resolvedRemoteToggle(controlKey, value >= 0.5);
    article.innerHTML = `
      <button class="toggle-control ${on ? "on" : ""}" type="button" aria-pressed="${on}">${on ? "ON" : "OFF"}</button>
      <label></label>
      <output></output>
    `;
    article.querySelector("label").textContent = remote.name || "Unassigned";
    article.querySelector("output").textContent = pending ? (on ? "On" : "Off") : (remote.display || "—");
    const button = article.querySelector(".toggle-control");
    button.title = `${remote.name || "Remote control"} · ${remote.display || (value >= 0.5 ? "On" : "Off")}`;
    button.setAttribute("aria-label", remote.name || "Remote control");
    button.addEventListener("pointerdown", () => { activeControls.add(controlKey); });
    button.addEventListener("pointerup", () => {
      setTimeout(() => { activeControls.delete(controlKey); }, 0);
    });
    button.addEventListener("pointercancel", () => { activeControls.delete(controlKey); });
    button.addEventListener("click", () => {
      const nextOn = !button.classList.contains("on");
      if (skin === "bw-roids") {
        sendValue(nextOn ? 1 : 0);
        activeControls.delete(controlKey);
        return;
      }
      button.classList.toggle("on", nextOn);
      button.textContent = nextOn ? "ON" : "OFF";
      button.title = `${remote.name || "Remote control"} · ${nextOn ? "On" : "Off"}`;
      article.querySelector("output").textContent = nextOn ? "On" : "Off";
      pendingRemoteButtons.set(controlKey, { value: nextOn, expires: performance.now() + 1200 });
      sendValue(nextOn ? 1 : 0);
      activeControls.delete(controlKey);
    });
    return article;
  }
  article.innerHTML = `
    <div class="knob" role="slider" tabindex="0" aria-label="Remote control" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(value * 100)}" style="--value:${value}"></div>
    <label></label>
    <output></output>
    <input type="range" min="0" max="1" step="${Number(remote.steps) > 1 ? 1 / (Number(remote.steps) - 1) : 0.001}" value="${value}" aria-label="Remote control">
  `;
  article.querySelector("label").textContent = remote.name || "Unassigned";
  article.querySelector("output").textContent = remote.display || "—";
  const knob = article.querySelector(".knob");
  knob.setAttribute("aria-label", remote.name || "Remote control");
  knob.title = `${remote.name || "Remote control"} · ${remote.display || "—"}`;
  const input = article.querySelector("input");
  if (fader) input.setAttribute("aria-label", remote.name || "Remote control");
  const output = article.querySelector("output");
  const updateVisual = (nextValue) => {
    const normalized = normalizeControlValue(remote, nextValue);
    knob.style.setProperty("--value", normalized);
    knob.setAttribute("aria-valuenow", String(Math.round(normalized * 100)));
    input.value = String(normalized);
    if (skin === defaultSkin.id) output.textContent = `${Math.round(normalized * 1000) / 10} %`;
    return normalized;
  };

  let dragStartY = 0;
  let dragStartValue = value;
  let dragValue = value;
  let lastDragSend = 0;
  let knobPointer;
  let touchDrag;
  let dragTuning;
  let didDrag;
  if (pairedClient) {
    knob.addEventListener("touchstart", event => {
      if (online && event.cancelable) event.preventDefault();
    }, { passive: false });
  }
  knob.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || knobPointer !== undefined || !online) return;
    event.preventDefault();
    knobPointer = event.pointerId;
    touchDrag = event.pointerType === "touch" || event.pointerType === "pen";
    dragTuning = event.pointerType === "touch" ? touchTuning() : null;
    didDrag = false;
    activeControls.add(controlKey);
    dragStartY = event.clientY;
    dragStartValue = clamp(input.value);
    dragValue = dragStartValue;
    knob.setPointerCapture?.(event.pointerId);
    if (!touchDrag) knob.focus({ preventScroll: true });
  });
  knob.addEventListener("pointermove", (event) => {
    if (knobPointer !== event.pointerId || !activeControls.has(controlKey)) return;
    const delta = dragStartY - event.clientY;
    const travel = touchDrag ? Math.sign(delta) * Math.max(0, Math.abs(delta) - (dragTuning?.tolerance ?? 4)) : delta;
    const next = clamp(dragStartValue + travel * (dragTuning?.speed ?? 100) / 14000);
    if (event.pointerType === "touch" && travel !== 0) article.toggleAttribute("data-touch-dragging", true);
    if (touchDrag && next === dragValue) return;
    dragValue = updateVisual(next);
    didDrag = true;
    if (event.timeStamp - lastDragSend > 24) {
      sendValue(dragValue);
      lastDragSend = event.timeStamp;
    }
  });
  const finishKnobDrag = (event) => {
    if (knobPointer !== event.pointerId) return;
    if (activeControls.has(controlKey) && (!touchDrag || didDrag)) sendValue(dragValue);
    cancelKnobDrag(event);
  };
  knob.addEventListener("pointerup", finishKnobDrag);
  function cancelKnobDrag(event) {
    if (knobPointer !== event.pointerId) return;
    knobPointer = undefined;
    article.removeAttribute("data-touch-dragging");
    activeControls.delete(controlKey);
  }
  knob.addEventListener("pointercancel", cancelKnobDrag);
  knob.addEventListener("lostpointercapture", cancelKnobDrag);
  knob.addEventListener("keydown", (event) => {
    const discreteIncrement = Number(remote.steps) > 1 ? 1 / (Number(remote.steps) - 1) : 0.01;
    const increments = {
      ArrowUp: discreteIncrement,
      ArrowRight: discreteIncrement,
      ArrowDown: -discreteIncrement,
      ArrowLeft: -discreteIncrement,
      PageUp: Math.max(0.1, discreteIncrement),
      PageDown: -Math.max(0.1, discreteIncrement),
    };
    let nextValue;
    if (event.key === "Home") nextValue = 0;
    else if (event.key === "End") nextValue = 1;
    else if (event.key in increments) nextValue = clamp(Number(input.value) + increments[event.key]);
    else return;
    event.preventDefault();
    sendValue(updateVisual(nextValue));
  });

  input.addEventListener("pointerdown", (event) => {
    activeControls.add(controlKey);
    if (fader && event.pointerType === "touch") article.setAttribute("data-touch-dragging", "");
    event.currentTarget.setPointerCapture?.(event.pointerId);
  });
  input.addEventListener("input", (event) => {
    const nextValue = updateVisual(input.value);
    if (fader && event.timeStamp - lastDragSend >= 65) {
      sendValue(nextValue);
      lastDragSend = event.timeStamp;
    }
  });
  input.addEventListener("change", () => sendValue(normalizeControlValue(remote, input.value)));
  for (const eventName of ["pointerup", "pointercancel", "lostpointercapture"]) {
    input.addEventListener(eventName, () => {
      article.removeAttribute("data-touch-dragging");
      activeControls.delete(controlKey);
    });
  }
  return article;
}

function controlsForBank(source = {}) {
  const remotePage = source.remotePages?.find((candidate) => candidate.offset === 0);
  const remotes = remotePage?.available !== false
    ? remotePage?.remotes || source.remotes || []
    : [];
  const controls = [];
  for (let control = 0; control < 8; control += 1) {
    controls.push({
      remote: remotes[control] || { index: control, exists: false, name: "", display: "", value: 0 },
      page: 0,
      pageName: remotePage?.name || source.page || "",
    });
  }
  return controls;
}

function remoteStructure({ remote, page, pageName }) {
  return {
    index: remote.index,
    page,
    pageName,
    name: remote.name,
    exists: remote.exists,
    kind: inferControlKind(remote),
    steps: Number(remote.steps) || 0,
  };
}

function resolvedRemoteToggle(controlKey, liveValue) {
  const pending = pendingRemoteButtons.get(controlKey);
  if (!pending) return { value: liveValue, pending: false };
  if (liveValue === pending.value || performance.now() >= pending.expires) {
    pendingRemoteButtons.delete(controlKey);
    return { value: liveValue, pending: false };
  }
  return { value: pending.value, pending: true };
}

function updateRemoteArticle(article, remote) {
  if (!article) return;
  const output = article.querySelector("output");
  if (article.classList.contains("toggle")) {
    const liveOn = clamp(remote.value) >= 0.5;
    const controlKey = article.dataset.controlKey;
    const hardware = article.dataset.appearance === "bw-roids";
    const { value: on, pending } = hardware ? { value: liveOn, pending: false } : resolvedRemoteToggle(controlKey, liveOn);
    const button = article.querySelector(".toggle-control");
    button?.classList.toggle("on", on);
    if (button) {
      button.textContent = on ? "ON" : "OFF";
      button.setAttribute("aria-pressed", String(on));
      button.title = `${remote.name || "Remote control"} · ${pending ? (on ? "On" : "Off") : (remote.display || "—")}`;
    }
    if (output) output.textContent = pending ? (on ? "On" : "Off") : (remote.display || "—");
  } else {
    const value = normalizeControlValue(remote, remote.value);
    const knob = article.querySelector(".knob");
    const input = article.querySelector('input[type="range"]');
    knob?.style.setProperty("--value", value);
    knob?.setAttribute("aria-valuenow", String(Math.round(value * 100)));
    if (knob) knob.title = `${remote.name || "Remote control"} · ${remote.display || "—"}`;
    if (input) input.value = String(value);
  }
  if (output && !article.classList.contains("toggle")) output.textContent = remote.display || "—";
}

function updateSavedBankValues(banks = []) {
  const rows = new Map(
    [...$("saved-banks").children]
      .filter((row) => row.dataset.sectionKey?.startsWith("bank:"))
      .map((row) => [Number(row.dataset.sectionKey.slice(5)), row]),
  );
  banks.forEach((bank) => {
    const row = rows.get(bank.index);
    controlsForBank(bank).forEach(({ remote, page }) => {
      const article = row?.querySelector(
        `.remote[data-remote-index="${remote.index}"][data-remote-page="${page}"]`,
      );
      updateRemoteArticle(article, remote);
    });
  });
}

function renderRemotes(remotes = []) {
  if (controlsActive("live:")) return;
  const source = {
    remotes,
    remotePages: state?.remotePages,
    page: state?.selected?.page,
  };
  const controls = controlsForBank(source);
  const skin = visibleSkin();
  const hardware = usesHardwareFaceplate(skin);
  const live = hardware ? liveFaceplateSource(state) : null;
  const grid = $("remotes");
  grid.hidden = !state?.connected;
  grid.toggleAttribute("data-hardware-strip", hardware && state?.connected);
  if (grid.hidden) {
    if (liveRenderKey) grid.replaceChildren();
    liveRenderKey = "";
    return;
  }
  const styleKeys = live?.controls.length && livePageStyleKeys(state, live, controlStyles());
  if (styleKeys && !workingPanel) {
    const migrated = migrateLivePageStyles(library.controlStyles, styleKeys);
    if (migrated !== library.controlStyles) {
      library = { ...library, controlStyles: migrated };
      void storeLibrary(current => ({ ...current, controlStyles: migrateLivePageStyles(current.controlStyles, styleKeys) }))
        .catch(() => { /* Keep the joined styles for this session. */ });
    }
  }
  const styleKey = styleKeys?.key;
  const trackColorOverride = workingPanel?.layout.useTrackColor;
  const renderKey = JSON.stringify([skin, live?.scope, remoteWriteToken(state?.selected), controls.map(remoteStructure), styleKey,
    trackColorOverride]);
  if (hardware) {
    if (renderKey === liveRenderKey) return;
    liveRenderKey = renderKey;
    const frame = makeLiveFrame(live, styleKey, trackColorOverride);
    const previous = grid.querySelector("iframe");
    if (previous?.style.height) frame.style.height = previous.style.height;
    grid.replaceChildren(frame);
    return;
  }
  if (renderKey === liveRenderKey) {
    controls.forEach(({ remote, page }) => {
      const article = $("remotes").querySelector(
        `.remote[data-remote-index="${remote.index}"][data-remote-page="${page}"]`,
      );
      updateRemoteArticle(article, remote);
    });
    return;
  }
  liveRenderKey = renderKey;
  grid.replaceChildren(...controls.map(({ remote, ...options }) => makeRemote(remote, options)));
}

function joopFaceplate(skin, banks) {
  if (skin !== "bw-roids") return null;
  const match = resolveSkin(joop, banks.filter(Boolean));
  if (!match) return null;
  const complete = joop.sections.every(section => section.rows.every(row => row.controls.every((name, index) =>
    resolveControl(match, section.page, row.slots?.[index] ?? index + (row.offset ?? 0), name))));
  return complete ? match : null;
}

function faceplatesFor(skin, banks, beforeMixer = []) {
  if (!usesHardwareFaceplate(skin)) return [];
  const groups = [];
  for (const bank of banks.filter(bank => bank?.pinned && bank.exists)) {
    const reference = pageReference(bank);
    if (!reference.controls.length) continue;
    const key = JSON.stringify([reference.track, reference.device, bank.trackColor, beforeMixer.includes(`bank:${bank.index}`)]);
    if (groups.at(-1)?.key !== key) groups.push({ key, banks: [] });
    groups.at(-1).banks.push(bank);
  }
  const result = [];
  for (const [groupIndex, { banks: group }] of groups.entries()) {
    const joop = pairedClient && bankView === "compact" ? null : joopFaceplate(skin, group);
    const joopBanks = joop ? [...joop.pages.values()] : [];
    if (joop && joopBanks.length === group.length && joopBanks.every((bank, index) => bank === group[index])) {
      result.push({ title: "Joop", target: joop.target, banks: joopBanks, groupIndex });
      continue;
    }
    for (let offset = 0; offset < group.length; offset += 4) {
      const pages = group.slice(offset, offset + 4);
      const references = pages.map(pageReference);
      result.push({ title: references[0].device, target: references[0].track, banks: pages, references, groupIndex });
    }
  }
  return result;
}

function makeFaceplateFrame(plate, { controlsOnly = false, useTrackColor } = {}) {
  const frame = document.createElement("iframe");
  frame.className = "roids-faceplate";
  const skin = skinById(visibleSkin());
  frame.title = `${plate.title} · ${skin.label}`;
  frame.dataset.device = plate.banks[0].device;
  frame.dataset.track = plate.target;
  if (plate.references) frame.style.setProperty("--faceplate-pages", plate.references.length);
  const query = new URLSearchParams({ embed: "1", skin: skin.id, track: plate.target, layout: bankView });
  if (skin.sectionColors) query.set("section-color", plate.groupIndex % skin.sectionColors);
  if (plate.references) {
    query.set("pages", JSON.stringify(plate.references));
    if (!controlsOnly) query.set("pins", JSON.stringify(plate.banks.map(bank => [bank.index, bank.pinToken ?? ""])));
  }
  if (controlsOnly) {
    query.set("controls-only", "1");
    query.set("track-colors", String(useTrackColor));
    frame.classList.add("composed-faceplate");
  }
  setFrameControlStyles(frame, query, faceplateBindings(plate));
  frame.src = `/app/roids/index.html?${query}`;
  frame.addEventListener("load", () => renderPanelTitle(state ?? offlineState()));
  return frame;
}

function makeLiveFrame({ scope, controls }, styleKey, trackColorOverride) {
  const frame = document.createElement("iframe");
  frame.className = "roids-faceplate roids-live-strip";
  frame.title = "Live Remote Controls";
  const selected = state.selected;
  const reference = { page: selected.page || "Remote Controls", controls };
  const query = new URLSearchParams({ embed: "1", skin: visibleSkin(), pages: JSON.stringify([reference]), "live-scope": JSON.stringify(scope) });
  if (typeof trackColorOverride === "boolean") query.set("track-colors", String(trackColorOverride));
  setFrameControlStyles(frame, query, [["0", styleKey, controls]]);
  frame.src = `/app/roids/index.html?${query}`;
  return frame;
}

function faceplateBindings(plate) {
  return (plate.references ?? plate.banks.map(pageReference)).map((reference, index) => {
    const bank = plate.banks[index];
    const key = devicePageStyleKey(reference, bank.pinToken, state?.savedBanks, controlStyles());
    return [plate.references ? String(index) : reference.page, key, reference.controls, bank];
  });
}

function setFrameControlStyles(frame, query, bindings) {
  frameControls.set(frame, bindings);
  const styles = frameStyles(bindings, controlStyles());
  if (Object.keys(styles).length) query.set("control-styles", JSON.stringify(styles));
}

function frameStyles(bindings, styles) {
  return Object.fromEntries(bindings.flatMap(([page, key]) => styles[key] ? [[page, styles[key]]] : []));
}

function faceplateKey(plate) {
  return [plate.target, plate.title, plate.groupIndex, bankView, plate.references,
    plate.banks.map(bank => [bank.index, bank.pinToken])];
}

window.addEventListener("message", event => {
  if (event.origin !== location.origin || !["bpp-faceplate-size", "bpp-live-ready", "bpp-faceplate-style", "bpp-faceplate-open", "bpp-faceplate-remove", "bpp-faceplate-drag", "bpp-faceplate-drag-cancel", "bpp-faceplate-reorder"].includes(event.data?.type)) return;
  const frame = [...document.querySelectorAll("iframe.roids-faceplate")].find(candidate => candidate.contentWindow === event.source);
  if (!frame) return;
  if (event.data.type === "bpp-faceplate-size" || event.data.type === "bpp-live-ready") {
    const height = event.data.height;
    if (Number.isInteger(height) && height >= 60 && height <= 4000) {
      if (frame.classList.contains("composed-faceplate")) {
        frame.style.setProperty("--faceplate-content-height", `${height}px`);
      } else {
        frame.style.height = `${height}px`;
      }
      if (event.data.type === "bpp-live-ready") frame.dataset.liveReady = "";
    }
  }
  if (event.data.type === "bpp-faceplate-style") openControlStyle(frame, event.data);
  if (event.data.type === "bpp-faceplate-drag-cancel") highlightProjectPage();
  if (["bpp-faceplate-open", "bpp-faceplate-remove", "bpp-faceplate-drag", "bpp-faceplate-reorder"].includes(event.data.type)) {
    const bank = frameControls.get(frame)?.find(([page]) => page === event.data.page)?.[3];
    if (!bank) return;
    if (event.data.type === "bpp-faceplate-open") {
      openPinnedPage(bank);
    } else if (event.data.type === "bpp-faceplate-remove") {
      if (!frame.classList.contains("composed-faceplate")) void removePinnedPage(bank);
    } else if (Number.isFinite(event.data.x) && Number.isFinite(event.data.y)) {
      const { left, top } = frame.getBoundingClientRect();
      const source = `bank:${bank.index}`;
      const target = projectPageAt(left + event.data.x, top + event.data.y);
      if (event.data.type === "bpp-faceplate-drag") {
        highlightProjectPage(target?.key === source ? null : target?.card);
      } else {
        highlightProjectPage();
        if (target) swapProjectPages(source, target.key);
      }
    }
  }
});

function openControlStyle(frame, { page, slot, x, y }) {
  const binding = frameControls.get(frame)?.find(([id]) => id === page);
  const name = binding?.[2].find(([index]) => index === slot)?.[1];
  const dialog = $("control-style");
  if (!name || dialog.open || !Number.isFinite(x) || !Number.isFinite(y)) return;
  const key = binding[1];
  controlStyleTarget = { frame, key, slot };
  $("control-style-title").textContent = `${name} control style`;
  const skin = skinById(visibleSkin());
  const style = controlStyleForSkin(skin, controlStyles()?.[key]?.[slot] ?? "auto");
  const options = $("control-style-form").querySelectorAll("button");
  for (const option of options) {
    option.hidden = controlStyleForSkin(skin, option.value) !== option.value;
    option.setAttribute("aria-current", String(option.value === style));
  }
  dialog.showModal();
  const rect = frame.getBoundingClientRect();
  dialog.style.left = `${Math.max(8, Math.min(rect.left + x, innerWidth - dialog.offsetWidth - 8))}px`;
  dialog.style.top = `${Math.max(8, Math.min(rect.top + y, innerHeight - dialog.offsetHeight - 8))}px`;
  dialog.querySelector('[aria-current="true"]')?.focus({ preventScroll: true });
}

$("control-style-form").addEventListener("submit", async event => {
  event.preventDefault();
  const { frame, key, slot } = controlStyleTarget;
  const style = event.submitter.value;
  const skin = skinById(visibleSkin());
  $("control-style").close();
  if (!frame.isConnected || controlStyleForSkin(skin, style) !== style) return;
  if (controlStyleForSkin(skin, controlStyles()?.[key]?.[slot] ?? "auto") === style) return;
  if (workingPanel || projectSections.groups.some(group => group.pages.some(page => pageKey(page) === key))) {
    const panel = activeComposition();
    updateComposition({ ...panel, controlStyles: withControlStyle(panel.controlStyles, key, slot, style) }, { restyle: true });
    return;
  } else if (!await saveLibrary(current => ({ ...current, controlStyles: withControlStyle(current.controlStyles, key, slot, style) }))) {
    showMessage("Browser storage is unavailable.");
    return;
  }
  render(state ?? offlineState());
});

function showProjectFaceplates(plates) {
  const host = $("project-faceplate");
  const key = JSON.stringify([visibleSkin(), plates.map(faceplateKey)]);
  if (host.dataset.target !== key) {
    highlightProjectPage();
    host.dataset.target = key;
    host.replaceChildren(...plates.map(plate => makeFaceplateFrame(plate)));
  }
  host.hidden = !plates.length;
}

function pageJumpMatches(next, jump) {
  return next.selected?.source === "device" && next.selected.pinToken === jump.pinToken &&
    JSON.stringify(liveFaceplateSource(next).controls) === jump.controls;
}

async function openPinnedPage({ index, pinToken }) {
  if (!online || !showRemoteControls || state?.pageJump !== true || !pinToken) return;
  const bank = state.savedBanks?.find(candidate => candidate.index === index);
  if (!bank?.pinned || !bank.exists || bank.pinToken !== pinToken) {
    showMessage("This pinned page is unavailable.");
    return;
  }

  const scrollPanel = $("panel-scroll");
  const grid = $("remotes");
  const jump = {
    pinToken,
    controls: JSON.stringify(pageReference(bank).controls.filter(([, name]) => name)),
    previousSelection: pendingPageJump?.previousSelection ?? state.selected,
  };
  pendingPageJump = jump;
  scrollPanel.dataset.pageJump = "";
  grid.style.height = `${grid.getBoundingClientRect().height}px`;
  let ready = false;
  try {
    await command("open-bank", { bank: index, text: pinToken });
    for (let attempt = 0; attempt < 30 && pendingPageJump === jump; attempt++) {
      if (pageJumpMatches(state, jump)) {
        const frame = grid.querySelector(".roids-live-strip");
        if (!frame || frame.hasAttribute("data-live-ready")) {
          ready = true;
          break;
        }
      }
      await new Promise(resolve => setTimeout(resolve, POLL_MS));
    }
  } catch { /* Failed commands and unconfirmed jumps use the same status. */ }
  if (pendingPageJump !== jump) return;
  pendingPageJump = undefined;
  grid.style.removeProperty("height");
  if (ready && showRemoteControls) {
    document.querySelector(".control-bank").scrollIntoView({ block: "nearest", behavior: "instant" });
  } else if (!ready) {
    render(state);
    showMessage("Bitwig didn’t open the pinned page.");
  }
  delete scrollPanel.dataset.pageJump;
}

function makePageHeader({ trackLabel, deviceLabel, name, detail }, bank) {
  const header = document.createElement("header");
  header.className = "saved-bank-header";
  const title = document.createElement("h3");
  title.className = "page-card-title";
  title.title = detail;
  const canJump = bank?.exists && bank.pinToken && state?.pageJump === true && showRemoteControls;
  const pageName = document.createElement(canJump ? "button" : "span");
  pageName.className = "page-card-name";
  pageName.textContent = name;
  if (canJump) {
    pageName.type = "button";
    pageName.title = `${detail} · Show in Remote Controls`;
    pageName.setAttribute("aria-label", `Show ${detail} in Remote Controls`);
    pageName.addEventListener("click", () => openPinnedPage(bank));
  }
  title.append(pageName);
  if (trackLabel || deviceLabel) {
    const context = document.createElement("span");
    context.className = "page-card-context";
    for (const [kind, text] of [["track", trackLabel], ["device", deviceLabel]]) {
      if (!text) continue;
      const label = document.createElement("span");
      label.className = `page-context-${kind}`;
      label.textContent = text;
      context.append(label);
    }
    title.append(context);
  }
  const source = document.createElement("span");
  source.className = "page-card-source";
  source.textContent = "DEV";
  source.title = "Device Remote Controls";
  header.append(title, source);
  return header;
}

function renderSavedBanks(banks = []) {
  const hasProjectSections = projectSections.groups.length > 0;
  $("saved-banks").hidden = Boolean(workingPanel);
  $("composed-banks").hidden = !workingPanel && !hasProjectSections;
  if (workingPanel) {
    showProjectFaceplates([]);
    renderComposition(banks);
    return;
  }
  if (controlsActive("bank:") || controlsActive("mixer:")) return;
  if (hasProjectSections) {
    const availableBanks = banks.filter(bank => bank.index !== provisionalPageSlot);
    const sectionBankIndices = new Set(projectSections.groups.flatMap(group => group.pages.map(reference =>
      matchPage(reference, availableBanks)?.index)));
    renderComposition(banks);
    banks = banks.filter(bank => !sectionBankIndices.has(bank.index));
  } else if ($("composed-banks").childElementCount) {
    $("composed-banks").replaceChildren();
    compositionKey = "";
  }
  const order = projectSectionOrder();
  const sortedBanks = [...banks].sort((a, b) => order.indexOf(`bank:${a.index}`) - order.indexOf(`bank:${b.index}`));
  const skin = visibleSkin();
  const compactMixer = showMixer && currentMixerPosition === "banks";
  const beforeMixer = compactMixer ? order.slice(0, order.indexOf("mixer")) : [];
  const plates = faceplatesFor(skin, sortedBanks, beforeMixer);
  const faceplateHost = $("project-faceplate");
  const mixerInFaceplates = compactMixer && plates.length > 0;
  const mixerHost = mixerInFaceplates ? faceplateHost : $("saved-banks");
  showProjectFaceplates(plates);
  if (!mixerInFaceplates) faceplateHost.querySelector(".mixer-card")?.remove();
  const match = plates.length > 0;
  const instrumentBanks = new Set(plates.flatMap(plate => plate.banks.map(bank => bank.index)));
  const pinned = banks.filter(bank => bank.pinned && !instrumentBanks.has(bank.index));
  const sectionOrder = order.join(",");
  const mixerStructure = (state?.mixer?.channels || []).map(({ index, pinned, exists, name, path, color, kind, trackNumber, master }) => (
    { index, pinned, exists, name, path, color, kind, trackNumber, master }
  ));
  const renderKey = JSON.stringify({
    pinned: pinned.map((bank) => ({
      index: bank.index,
      exists: bank.exists,
      track: bank.track,
      trackPath: bank.trackPath,
      trackColor: bank.trackColor,
      device: bank.device,
      page: bank.page,
      pageIndex: bank.pageIndex,
      pageCount: bank.pageCount,
      pinToken: bank.pinToken,
      controls: controlsForBank(bank).map(remoteStructure),
    })),
    compactMixer,
    mixer: compactMixer ? [currentMixerWidth, mixerStructure, mixerInFaceplates && faceplateHost.dataset.target] : null,
    sectionOrder,
    useTrackColor: state?.settings?.useTrackColor === true,
    canJump: state?.pageJump === true && showRemoteControls,
    skin,
    instrument: match,
  });
  const panel = document.querySelector(".saved-banks-panel");
  panel.hidden = !match && !pinned.length && !compactMixer && !hasProjectSections;
  if (renderKey === savedRenderKey) {
    updateSavedBankValues(pinned);
    if (compactMixer) updateMixerValues(mixerHost, state?.mixer?.channels || []);
    return;
  }
  savedRenderKey = renderKey;
  if (!pinned.length && !compactMixer) {
    $("saved-banks").replaceChildren();
    return;
  }
  const titles = pageTitleParts(pinned.map(bank => ({
    track: bank.trackPath || bank.track,
    device: bank.device,
    page: bank.exists ? bank.page : "Unavailable",
  })));
  const sections = pinned.map((bank, index) => {
    const row = document.createElement("article");
    row.className = "saved-bank";
    row.dataset.sectionKey = `bank:${bank.index}`;
    if (state?.settings?.useTrackColor && bank.trackColor) {
      row.style.setProperty("--track-accent", bank.trackColor);
      row.style.setProperty("--page-name-color", "var(--text)");
    }
    const title = titles[index];
    const header = makePageHeader({ ...title, detail: `${title.detail} ${ordinal(bank.pageIndex, bank.pageCount)}` }, bank);
    header.append(removePageButton(`Remove saved page ${title.detail}`, () => void removePinnedPage(bank)));
    const controls = document.createElement("div");
    controls.className = "saved-bank-controls";
    if (bank.exists) controls.replaceChildren(...controlsForBank(bank).map(({ remote, ...options }) => (
      makeRemote(remote, { ...options, bank: bank.index })
    )));
    row.append(header, controls);
    attachSectionDrag(row, header);
    return row;
  });
  if (mixerInFaceplates) {
    const previousMixer = faceplateHost.querySelector(".mixer-card");
    previousMixer?.remove();
    const nextPlate = plates.findIndex(plate => !beforeMixer.includes(`bank:${plate.banks[0].index}`));
    faceplateHost.insertBefore(makeMixerSection(true), faceplateHost.children[nextPlate] ?? null);
  } else if (compactMixer) {
    sections.push(makeMixerSection(true));
  }
  sections.sort((a, b) => {
    const left = order.indexOf(a.dataset.sectionKey);
    const right = order.indexOf(b.dataset.sectionKey);
    return (left < 0 ? 999 : left) - (right < 0 ? 999 : right);
  });
  $("saved-banks").replaceChildren(...sections);
  if (compactMixer) updateMixerValues(mixerHost, state?.mixer?.channels || []);
}

function renderComposition(banks) {
  if (activeControls.size) return;
  banks = banks.filter(bank => bank.index !== provisionalPageSlot);
  const root = $("composed-banks");
  root.closest(".saved-banks-panel").hidden = false;
  const groups = activeComposition().groups.map(group => ({
    ...group, resolved: group.pages.map(reference => resolvePage(reference, banks)),
  }));
  const compactMixer = workingPanel && showMixer && currentMixerPosition === "banks";
  const mixerChannels = mixerChannelsForRender(state?.mixer?.channels);
  const useTrackColor = settingValue(state, "useTrackColor", false);
  const skin = visibleSkin();
  const key = JSON.stringify([skin, groups.map(group => [group.name, group.pages.map((ref, index) => {
    const { bank, candidates } = group.resolved[index];
    return [pageKey(ref), candidates, bank?.index, bank?.pinToken, bank?.trackColor, bank && controlsForBank(bank).map(remoteStructure)];
  })]), bankView, useTrackColor, state?.pageJump === true && showRemoteControls,
    compactMixer, compactMixer && [currentMixerWidth,
      mixerChannels.map(({ index, name, path, color, kind, trackNumber }) => [index, name, path, color, kind, trackNumber])]]);
  if (key !== compositionKey && !document.activeElement?.matches(".library-group-caption input")) {
    const titles = pageTitleParts(groups.flatMap(group => group.pages));
    let titleIndex = 0;
    root.replaceChildren(...groups.map((group, groupIndex) => {
      const section = document.createElement("section");
      section.className = "library-group";
      section.dataset.groupIndex = String(groupIndex);
      section.dataset.pageCount = String(group.pages.length);
      if (group.name && group.name !== "Pinned pages") {
        section.append(makeGroupCaption(group.name, groupIndex));
      }
      const pages = document.createElement("div");
      pages.className = "library-group-pages";
      group.pages.forEach((reference, index) => {
        const { bank, candidates } = group.resolved[index];
        const row = document.createElement("article");
        row.className = "saved-bank";
        row.dataset.sectionKey = `${groupIndex}:${index}`;
        const title = titles[titleIndex++];
        const label = [title.context, title.name].filter(Boolean).join(" · ");
        const header = makePageHeader(title, bank);
        row.append(header);
        if (bank) {
          row.dataset.composedBank = String(bank.index);
          if (useTrackColor && bank.trackColor) {
            row.style.setProperty("--track-accent", bank.trackColor);
            row.style.setProperty("--page-name-color", "var(--text)");
          }
        } else {
          row.classList.add("preset-placeholder");
          const connect = document.createElement("button");
          connect.type = "button";
          connect.className = "preset-connect";
          connect.textContent = "Use Current Page";
          if (candidates > 1) connect.dataset.hint = `${candidates} matching pins in this project.`;
          connect.setAttribute("aria-label", `Use Current Page for ${label}`);
          connect.addEventListener("click", () => connectPresetPage(groupIndex, index, reference));
          header.append(connect);
        }
        header.append(removePageButton(`Remove page ${label}`, () => changePanelPages(groupIndex, index)));
        attachSectionDrag(row, header, swapPresetPages);
        if (bank && reference.controls.length && usesHardwareFaceplate(skin)) {
          row.append(makeFaceplateFrame({
            title: title.detail, target: reference.track, banks: [bank], references: [reference], groupIndex,
          }, { controlsOnly: true, useTrackColor }));
        } else {
          const controls = document.createElement("div");
          controls.className = "saved-bank-controls";
          controls.replaceChildren(...controlsForBank(bank ?? undefined).map(({ remote, ...options }) => makeRemote(remote, {
            ...options, bank: bank?.index,
            canWrite: () => Boolean(bank) &&
              matchPage(reference, (state?.savedBanks ?? []).filter(item => item.index !== provisionalPageSlot))?.index === bank.index,
          })));
          row.append(controls);
        }
        pages.append(row);
      });
      if (pages.childElementCount) section.append(pages);
      return section;
    }));
    if (compactMixer) root.append(makeMixerSection(true));
    compositionKey = key;
    layoutCompositionGroups();
  }
  const navigatorPage = navigatorDevicePage(state);
  for (const button of root.querySelectorAll(".preset-connect")) {
    button.disabled = connectingPage || !navigatorPage;
    button.title = connectingPage ? "Connecting the selected page…" : navigatorPage
      ? [`Use ${navigatorPage.device} · ${navigatorPage.page} in this slot.`, button.dataset.hint].filter(Boolean).join(" ")
      : "Select a device Remote Controls page in the Navigator.";
  }
  for (const bank of banks) {
    const rows = root.querySelectorAll(`[data-composed-bank="${bank.index}"]`);
    if (!rows.length) continue;
    for (const { remote } of controlsForBank(bank)) {
      for (const row of rows) updateRemoteArticle(row.querySelector(`[data-remote-index="${remote.index}"]`), remote);
    }
  }
  if (compactMixer) updateMixerValues(root, state?.mixer?.channels ?? []);
}

function layoutCompositionGroups() {
  const root = $("composed-banks");
  if (root.hidden) return;
  const style = getComputedStyle(root);
  const columns = Number(style.getPropertyValue("--page-columns")) || 1;
  const rows = [];
  let available = columns;
  for (const item of root.children) {
    const pageCount = Number(item.dataset.pageCount);
    const width = item.classList.contains("mixer-full") ? columns
      : item.classList.contains("mixer-half") ? Number(style.getPropertyValue("--mixer-half-span")) || 1 : 1;
    const span = Math.min(columns, pageCount || width);
    if (pageCount) item.style.setProperty("--group-columns", span);
    if (available === columns || span > available) {
      rows.push([]);
      available = columns;
    }
    rows.at(-1).push({ item, caption: Boolean(item.querySelector(":scope > .library-group-caption")) });
    available -= span;
  }
  for (const row of rows) {
    const hasCaption = row.some(({ caption }) => caption);
    for (const { item, caption } of row) {
      item.toggleAttribute("data-align-section-caption", hasCaption && !caption);
    }
  }
}

new ResizeObserver(layoutCompositionGroups).observe($("composed-banks"));

function makeGroupCaption(name, groupIndex) {
  const caption = document.createElement("h2");
  caption.className = "library-group-caption";
  const label = document.createElement("button");
  label.type = "button";
  label.textContent = name;
  label.setAttribute("aria-label", `Rename section ${name}`);
  label.title = "Rename section";
  caption.append(label);
  label.addEventListener("click", () => {
    const panel = activeComposition();
    const input = document.createElement("input");
    input.value = name;
    input.maxLength = 128;
    input.setAttribute("aria-label", "Section name");
    let finished = false;
    const finish = (save, restoreFocus) => {
      if (finished) return;
      finished = true;
      const updatedName = input.value.trim();
      caption.replaceChildren(label);
      if (save && activeComposition() === panel && updatedName !== name) {
        const groups = panel.groups.map((group, index) => index === groupIndex ? { ...group, name: updatedName } : group);
        updateComposition({ ...panel, groups });
      }
      if (restoreFocus) {
        const updatedGroup = $("composed-banks").querySelector(`[data-group-index="${groupIndex}"]`);
        (updatedGroup?.querySelector(".library-group-caption button") ?? $("sections-open")).focus();
      }
    };
    input.addEventListener("blur", () => finish(true, false));
    input.addEventListener("keydown", event => {
      if (event.key !== "Enter" && event.key !== "Escape") return;
      event.preventDefault();
      finish(event.key === "Enter", true);
    });
    caption.replaceChildren(input);
    input.focus();
    input.select();
  });
  return caption;
}

async function removePinnedPage({ index, pinToken }) {
  const bank = state?.savedBanks?.find(item => item.index === index);
  if (!online || !bank?.pinned || bank.pinToken !== pinToken) return;
  try {
    await command("release-bank", { bank: index });
  } catch {
    showMessage("Bitwig didn’t remove the pinned page.");
  }
}

function removePageButton(label, remove) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "saved-bank-remove";
  button.draggable = false;
  button.textContent = "×";
  button.setAttribute("aria-label", label);
  button.title = label;
  button.addEventListener("click", remove);
  return button;
}

function changePanelPages(groupIndex, pageIndex, replacement) {
  updateComposition(editPanelPages(activeComposition(), groupIndex, pageIndex, replacement));
}

function swapPresetPages(sourceKey, targetKey) {
  const panel = activeComposition();
  const next = swapPanelPages(panel, sourceKey, targetKey);
  if (next !== panel) updateComposition(next);
}

function navigatorDevicePage(snapshot) {
  const selected = snapshot?.selected;
  const page = snapshot?.remotePages?.find(item => item.offset === 0);
  if (!snapshot?.connected || selected?.source === "project" || !selected?.device || !selected.pageIndex ||
      page?.available === false) return null;
  const remotes = page?.remotes ?? snapshot.remotes;
  if (!remotes?.some(control => control.exists !== false && control.name)) return null;
  return { ...selected, remotes };
}

async function waitForPagePin(predicate) {
  for (let attempt = 0; attempt < 15; attempt++) {
    await new Promise(resolve => setTimeout(resolve, POLL_MS));
    const snapshot = await getLiveState();
    if (predicate(snapshot.savedBanks ?? [])) return snapshot;
  }
  throw new Error("Bitwig didn’t confirm the page change. Try again.");
}

async function connectPresetPage(groupIndex, pageIndex, reference) {
  const panel = activeComposition();
  const selected = navigatorDevicePage(state);
  if (connectingPage || !selected || panel?.groups[groupIndex]?.pages[pageIndex] !== reference) return;
  connectingPage = true;
  renderComposition(state.savedBanks ?? []);
  try {
    const live = await getLiveState();
    const current = navigatorDevicePage(live);
    if (!current || current.pinToken !== selected.pinToken ||
        current.trackIndex !== selected.trackIndex || current.deviceIndex !== selected.deviceIndex ||
        current.pageIndex !== selected.pageIndex || pageKey(pageReference(current)) !== pageKey(pageReference(selected))) {
      throw new Error("The current page changed. Try again.");
    }
    let latest = live;
    const banks = live.savedBanks ?? [];
    let bank = current.pinToken && banks.find(item => item.pinned && item.exists && item.pinToken === current.pinToken);
    if (!bank) {
      const used = new Set(banks.filter(item => item.pinned).map(item => item.index));
      const capacity = live.savedBankCapacity ?? SAVED_BANK_CAPACITY;
      const slot = Array.from({ length: capacity }, (_, index) => index).find(index => !used.has(index));
      if (slot === undefined) throw new Error("All saved page slots are in use.");
      provisionalPageSlot = slot;
      await command("add-bank", { bank: slot, ...(current.pinToken && { text: current.pinToken }) });
      latest = await waitForPagePin(updatedBanks => {
        bank = updatedBanks.find(item => item.pinned && item.exists && item.index === slot);
        if (!bank) return false;
        if (current.pinToken) return bank.pinToken === current.pinToken;
        return bank.track === current.track && bank.pageIndex === current.pageIndex &&
          pageKey(pageReference(bank)) === pageKey(pageReference({ ...current, trackPath: bank.trackPath }));
      });
      const existing = resolvePage(pageReference(bank), latest.savedBanks.filter(item => item.index !== slot));
      if (existing.candidates || activeComposition() !== panel) {
        const canReuse = existing.bank && (!current.pinToken || existing.bank.pinToken === current.pinToken);
        await command("release-bank", { bank: slot });
        latest = await waitForPagePin(updatedBanks => !updatedBanks.some(item => item.pinned && item.index === slot));
        if (activeComposition() !== panel) return;
        if (!canReuse) throw new Error("That page has more than one matching pin.");
        bank = existing.bank;
      }
    }
    if (activeComposition() !== panel || (!workingPanel && latest.projectSectionsSession !== projectSectionsSession)) return;
    const replacement = pageReference(bank);
    if (!matchPage(replacement, latest.savedBanks ?? [])) throw new Error("That page has more than one matching pin.");
    provisionalPageSlot = undefined;
    state = latest;
    changePanelPages(groupIndex, pageIndex, replacement);
  } catch (error) {
    showMessage(error.message);
  } finally {
    provisionalPageSlot = undefined;
    connectingPage = false;
    if (activeComposition().groups.length) renderComposition(state.savedBanks ?? []);
  }
}

function mixerChannelsForRender(channels = []) {
  return channels
    .filter((channel) => channel.pinned && channel.exists)
    .sort((left, right) => Number(left.master) - Number(right.master) || left.index - right.index);
}

function makeMixerChannel(channel, compact) {
  const article = document.createElement("article");
  const kind = ["group", "effect", "master"].includes(channel?.kind) ? channel.kind : "track";
  article.className = `mixer-channel${compact ? " compact" : ""} channel-${kind}`;
  article.dataset.index = String(channel?.index ?? 0);
  if (!channel?.pinned || !channel?.exists) {
    article.classList.add("empty");
    return article;
  }
  if (channel.color) article.style.setProperty("--mixer-track-color", channel.color);
  article.innerHTML = `
    <button class="mixer-remove" type="button" aria-label="Remove mixer track">×</button>
    <div class="pan-control" role="slider" tabindex="0" aria-label="Pan" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(clamp(channel.pan) * 100)}" style="--value:${clamp(channel.pan)}">
      <span class="mixer-dial dial" aria-hidden="true"><span class="dial-face"><span class="dial-arc"></span><span class="dial-cap"></span></span></span>
    </div>
    <span class="mixer-track-number"></span>
    <div class="mixer-strip-core">
      <span class="mixer-channel-name"></span>
      <div class="volume-control" role="slider" tabindex="0" aria-label="Volume" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(clamp(channel.volume) * 100)}" style="--value:${clamp(channel.volume)}">
        <div class="mixer-meter" style="--level:${clamp(channel.meter)}"></div>
      </div>
    </div>
    <div class="mixer-buttons">
      <button class="mute-control ${channel.mute ? "active" : ""}" type="button" aria-label="Mute">M</button>
      <button class="solo-control ${channel.solo ? "active" : ""}" type="button" aria-label="Solo">S</button>
      <button class="arm-control ${channel.arm ? "active" : ""}" type="button" aria-label="Record arm">R</button>
    </div>
    <output class="mixer-level" aria-hidden="true"></output>
  `;
  const name = article.querySelector(".mixer-channel-name");
  name.textContent = channel.name || "Unavailable";
  name.title = channel.path || channel.name || "";
  const trackLabel = channel.name || "track";
  const trackNumber = article.querySelector(".mixer-track-number");
  trackNumber.textContent = channel.trackNumber > 0 ? String(channel.trackNumber).padStart(2, "0") : "—";
  trackNumber.title = channel.trackNumber > 0 ? `Track ${channel.trackNumber}` : "Track number unavailable";
  const remove = article.querySelector(".mixer-remove");
  remove.setAttribute("aria-label", `Remove ${trackLabel} from mixer`);
  remove.title = `Remove ${trackLabel} from mixer`;
  const volume = article.querySelector(".volume-control");
  const pan = article.querySelector(".pan-control");
  volume.setAttribute("aria-label", `Volume · ${trackLabel}`);
  pan.setAttribute("aria-label", `Pan · ${trackLabel}`);
  volume.title = `Level · ${channel.volumeDisplay || "—"}`;
  article.querySelector(".mixer-level").textContent = channel.volumeDisplay || "—";
  pan.title = `Pan · ${channel.panDisplay || "—"}`;
  article.querySelector(".mute-control").title = "Mute";
  article.querySelector(".solo-control").title = "Solo";
  article.querySelector(".arm-control").title = "Record arm";
  const bindValueControl = (selector, field, action, absolute) => {
    const control = article.querySelector(selector);
    const gestureKey = `mixer:${channel.index}:${field}`;
    let pointer;
    let touch;
    let startY = 0;
    let startValue = clamp(channel[field]);
    const send = (value) => {
      const next = clamp(value);
      control.style.setProperty("--value", next);
      control.setAttribute("aria-valuenow", String(Math.round(next * 100)));
      command(action, { index: channel.index, value: next });
    };
    control.addEventListener("pointerdown", (event) => {
      if (event.button !== 0 || pointer !== undefined || !online) return;
      event.preventDefault();
      pointer = event.pointerId;
      touch = event.pointerType !== "mouse";
      activeControls.add(gestureKey);
      startY = event.clientY;
      startValue = Number(control.style.getPropertyValue("--value")) || 0;
      control.setPointerCapture(event.pointerId);
      if (absolute && !touch) {
        const bounds = control.getBoundingClientRect();
        send((bounds.bottom - event.clientY) / bounds.height);
      }
    });
    control.addEventListener("pointermove", (event) => {
      if (pointer !== event.pointerId || !activeControls.has(gestureKey)) return;
      if (absolute && !touch) {
        const bounds = control.getBoundingClientRect();
        send((bounds.bottom - event.clientY) / bounds.height);
      } else {
        const distance = startY - event.clientY;
        const travel = absolute ? Math.max(control.clientHeight, 64) : 120;
        send(startValue + distance / travel);
      }
    });
    const release = (event) => {
      if (pointer !== event.pointerId) return;
      pointer = undefined;
      activeControls.delete(gestureKey);
    };
    control.addEventListener("pointerup", release);
    control.addEventListener("pointercancel", release);
    control.addEventListener("lostpointercapture", release);
    control.addEventListener("keydown", (event) => {
      if (!["ArrowUp", "ArrowRight", "ArrowDown", "ArrowLeft"].includes(event.key)) return;
      event.preventDefault();
      const direction = event.key === "ArrowUp" || event.key === "ArrowRight" ? 1 : -1;
      send((Number(control.style.getPropertyValue("--value")) || 0) + direction * 0.01);
    });
  };
  bindValueControl(".volume-control", "volume", "set-mixer-volume", true);
  bindValueControl(".pan-control", "pan", "set-mixer-pan", false);
  const bindToggle = (selector, field, action) => {
    const button = article.querySelector(selector);
    button.setAttribute("aria-label", `${button.getAttribute("aria-label")} · ${trackLabel}`);
    button.setAttribute("aria-pressed", String(Boolean(channel[field])));
    button.addEventListener("click", () => {
      const value = !button.classList.contains("active");
      button.setAttribute("aria-pressed", String(value));
      button.classList.toggle("active", value);
      pendingMixerButtons.set(`${channel.index}:${field}`, { value, expires: performance.now() + 1200 });
      command(action, { index: channel.index, value: value ? 1 : 0 });
    });
  };
  bindToggle(".mute-control", "mute", "set-mixer-mute");
  bindToggle(".solo-control", "solo", "set-mixer-solo");
  bindToggle(".arm-control", "arm", "set-mixer-arm");
  article.querySelector(".mixer-remove")?.addEventListener("click", () => command("release-mixer-track", { index: channel.index }));
  return article;
}

function updateMixerValues(container, channels) {
  for (const channel of channels) {
    const article = container.querySelector(`.mixer-channel[data-index="${channel.index}"]`);
    if (!article || !channel.pinned || !channel.exists) continue;
    article.querySelector(".mixer-meter")?.style.setProperty("--level", clamp(channel.meter));
    const volume = article.querySelector(".volume-control");
    const pan = article.querySelector(".pan-control");
    if (volume) volume.title = `Level · ${channel.volumeDisplay || "—"}`;
    if (pan) pan.title = `Pan · ${channel.panDisplay || "—"}`;
    if (!controlsActive(`mixer:${channel.index}:`)) {
      article.querySelector(".mixer-level").textContent = channel.volumeDisplay || "—";
      for (const [control, value] of [[volume, channel.volume], [pan, channel.pan]]) {
        control.style.setProperty("--value", clamp(value));
        control.setAttribute("aria-valuenow", String(Math.round(clamp(value) * 100)));
      }
    }
    for (const [field, selector] of [["mute", ".mute-control"], ["solo", ".solo-control"], ["arm", ".arm-control"]]) {
      const key = `${channel.index}:${field}`;
      const pending = pendingMixerButtons.get(key);
      if (pending && channel[field] === pending.value) pendingMixerButtons.delete(key);
      const value = pending && performance.now() < pending.expires ? pending.value : channel[field] === true;
      if (pending && performance.now() >= pending.expires) pendingMixerButtons.delete(key);
      const button = article.querySelector(selector);
      button.classList.toggle("active", value);
      button.setAttribute("aria-pressed", String(value));
    }
  }
}

function makeMixerSection(compact) {
  const section = document.createElement(compact ? "article" : "div");
  section.className = compact ? `saved-bank mixer-card mixer-${currentMixerWidth}` : "mixer-content";
  section.dataset.sectionKey = "mixer";
  const header = document.createElement("div");
  header.className = "module-header";
  header.innerHTML = `<strong>MIXER</strong><div class="module-actions"><button type="button" draggable="false" data-action="track" title="Add the selected Bitwig track">＋ TRACK</button><button type="button" draggable="false" data-action="all" title="Add eligible Bitwig tracks, up to 32">＋ ALL</button></div>`;
  header.querySelector('[data-action="track"]').addEventListener("click", () => command("add-mixer-track"));
  header.querySelector('[data-action="all"]').addEventListener("click", () => command("add-mixer-all"));
  const grid = document.createElement("div");
  grid.className = "mixer-grid strips";
  const visibleChannels = mixerChannelsForRender(state?.mixer?.channels);
  grid.style.setProperty("--mixer-columns", Math.max(1, visibleChannels.length));
  grid.replaceChildren(...visibleChannels.map((channel) => makeMixerChannel(channel, compact)));
  section.append(header, grid);
  if (compact && !workingPanel) attachSectionDrag(section, header);
  return section;
}

function projectPageAt(x, y) {
  const hit = document.elementFromPoint(x, y);
  if (hit?.matches("#project-faceplate iframe")) {
    const { left, top } = hit.getBoundingClientRect();
    const page = hit.contentDocument?.elementFromPoint(x - left, y - top)?.closest("[data-pinned-page]");
    const bank = frameControls.get(hit)?.find(([id]) => id === page?.dataset.pinnedPage)?.[3];
    return bank && { key: `bank:${bank.index}`, card: page };
  }
  const card = hit?.closest("#saved-banks [data-section-key], #project-faceplate .mixer-card");
  return card && { key: card.dataset.sectionKey, card };
}

function highlightProjectPage(card = null) {
  if (highlightedProjectPage === card) return;
  highlightedProjectPage?.classList.remove("drag-over");
  highlightedProjectPage = card;
  card?.classList.add("drag-over");
}

function attachSectionDrag(section, header, swap = swapProjectPages) {
  header.classList.add("page-drag-handle");
  let drag;
  let highlighted;
  const cardAt = event => {
    const card = document.elementFromPoint(event.clientX, event.clientY)
      ?.closest("[data-section-key]:has(> .page-drag-handle)");
    const grid = section.closest("#saved-banks, #composed-banks");
    return card && card !== section && grid?.contains(card) ? card : null;
  };
  const hasMoved = event => Math.hypot(event.clientX - drag.x, event.clientY - drag.y) >= 6;
  const clearDrag = () => {
    highlighted?.classList.remove("drag-over");
    highlighted = null;
    drag = null;
  };
  header.addEventListener("pointerdown", event => {
    if (!event.isPrimary || event.button !== 0 || event.target.closest("button, input, select, a")) return;
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY };
    header.setPointerCapture(event.pointerId);
  });
  header.addEventListener("pointermove", event => {
    if (drag?.id !== event.pointerId || !hasMoved(event)) return;
    const card = cardAt(event);
    if (highlighted === card) return;
    highlighted?.classList.remove("drag-over");
    highlighted = card;
    highlighted?.classList.add("drag-over");
  });
  header.addEventListener("pointerup", event => {
    if (drag?.id !== event.pointerId) return;
    const moved = hasMoved(event);
    const target = moved && (swap === swapProjectPages
      ? projectPageAt(event.clientX, event.clientY)?.key : cardAt(event)?.dataset.sectionKey);
    clearDrag();
    if (target && target !== section.dataset.sectionKey) swap(section.dataset.sectionKey, target);
    if (!moved) header.querySelector("button.page-card-name")?.click();
  });
  header.addEventListener("lostpointercapture", clearDrag);
}

function projectSectionOrder() {
  const current = settingValue(state ?? {}, "sectionOrder", DEFAULT_SECTION_ORDER);
  return [...new Set([...current.split(","), ...DEFAULT_SECTION_ORDER.split(",")])];
}

function swapProjectPages(sourceKey, targetKey) {
  if (sourceKey === targetKey || !state) return;
  const sections = projectSectionOrder();
  const sourceIndex = sections.indexOf(sourceKey);
  const targetIndex = sections.indexOf(targetKey);
  if (sourceIndex < 0 || targetIndex < 0) return;
  [sections[sourceIndex], sections[targetIndex]] = [sections[targetIndex], sections[sourceIndex]];
  const order = sections.join(",");
  pendingSettings.set("sectionOrder", order);
  renderSavedBanks(state.savedBanks);
  command("set-section-order", { text: order });
}

function renderMixer(mixer = {}) {
  const panel = $("mixer-panel");
  const full = showMixer && currentMixerPosition !== "banks";
  panel.hidden = !full;
  if (!full) return;
  panel.classList.toggle("mixer-half", currentMixerWidth === "half");
  panel.classList.toggle("mixer-quarter", currentMixerWidth === "quarter");
  const visibleChannels = mixerChannelsForRender(mixer.channels);
  $("mixer-grid").style.setProperty("--mixer-columns", Math.max(1, visibleChannels.length));
  const structureKey = JSON.stringify(visibleChannels.map(
    ({ index, pinned, exists, name, path, color, kind, trackNumber, master }) => (
      { index, pinned, exists, name, path, color, kind, trackNumber, master }
    ),
  ));
  if (structureKey !== mixerRenderKey && !controlsActive("mixer:")) {
    mixerRenderKey = structureKey;
    $("mixer-grid").replaceChildren(...visibleChannels.map((channel) => makeMixerChannel(channel, false)));
  }
  updateMixerValues($("mixer-grid"), mixer.channels || []);
}

function layoutPanels() {
  const chassis = $("roids-chassis");
  const topbar = document.querySelector(".topbar");
  const unified = usesHardwareFaceplate(visibleSkin());
  chassis.hidden = !unified;
  if (unified && topbar.parentElement !== chassis) chassis.prepend(topbar);
  if (!unified && topbar.parentElement === chassis) chassis.after(topbar);
  const controlBank = document.querySelector(".control-bank");
  const mixerPanel = $("mixer-panel");
  const savedBanksPanel = document.querySelector(".saved-banks-panel");
  const panels = [];
  if (currentMixerPosition === "top") panels.push(mixerPanel);
  if (currentRemoteControlsPosition === "top") panels.push(controlBank);
  if (currentMixerPosition === "mid") panels.push(mixerPanel);
  panels.push(savedBanksPanel);
  if (currentRemoteControlsPosition === "bottom") panels.push(controlBank);
  if (currentMixerPosition === "bottom" || currentMixerPosition === "banks") panels.push(mixerPanel);
  let anchor = topbar;
  panels.forEach((panel) => {
    if (panel.previousElementSibling !== anchor) anchor.after(panel);
    anchor = panel;
  });
}

function renderPanelTitle(next) {
  const defaultTitle = "Performance Panel";
  const saved = settingValue(next, "panelTitle", defaultTitle).trim();
  for (const frame of document.querySelectorAll(".saved-banks-panel iframe.roids-faceplate")) {
    frame.contentDocument?.documentElement?.toggleAttribute("data-navigator-hidden", !showRemoteControls);
  }
  const title = saved || defaultTitle;
  $("panel-title").textContent = title;
  if (document.activeElement !== $("panel-title-setting")) $("panel-title-setting").value = title;
}

function render(next) {
  state = next;
  syncProjectSections(next);
  if (skinSelection?.sent && next.settings?.panelSkin === skinSelection.skin) skinSelection = undefined;
  if (!pairedClient && next.settings?.panelSkin === "" && !skinSeeded && library.skin !== defaultSkin.id) {
    skinSeeded = true;
    void command("set-panel-skin", { text: library.skin, index: 0 }).catch(() => {});
  }
  // Bitwig can report the track, device, and controls in separate snapshots.
  const waitingForJump = next.connected && pendingPageJump && !pageJumpMatches(next, pendingPageJump);
  renderHeader(waitingForJump ? { ...next, selected: pendingPageJump.previousSelection } : next);
  renderTransport(next.transport);
  if (!waitingForJump) renderRemotes(next.remotes);
  renderMixer(next.mixer);
  renderSavedBanks(next.savedBanks);
  renderPanelTitle(next);
  layoutPanels();
  const styles = controlStyles();
  for (const frame of document.querySelectorAll("iframe.roids-faceplate")) {
    // Chrome's error page is cross-origin when a faceplate fails to load.
    const faceplate = frame.contentDocument?.defaultView;
    if (!faceplate) continue;
    const overrides = frameStyles(frameControls.get(frame) ?? [], styles);
    faceplate.dispatchEvent(new CustomEvent("bpp-state", { detail: { state: next, overrides } }));
  }
}

async function poll() {
  if (polling) return;
  clearTimeout(pollTimer);
  polling = true;
  try {
    const live = await getLiveState();
    online = true;
    setDeviceConnection("connected");
    render(live);
  } catch (error) {
    if (online || !state) {
      online = false;
      activeControls.clear();
      pendingRemoteButtons.clear();
      pendingMixerButtons.clear();
      render(offlineState());
    }
  } finally {
    polling = false;
    pollTimer = setTimeout(poll, pairedClient && !online ? 750 : POLL_MS);
  }
}

for (const action of ["previous-page", "next-page", "previous-track", "next-track", "previous-device", "next-device"]) {
  $(action).addEventListener("click", event => {
    if (event.detail && hasTouchDrag()) return;
    command(action);
  });
}

function hasTouchDrag() {
  const selector = "[data-touch-dragging]";
  return Boolean(document.querySelector(selector)) ||
    [...document.querySelectorAll("iframe.roids-faceplate")].some(frame => frame.contentDocument?.querySelector(selector));
}
for (const source of ["device", "project"]) {
  $(`source-${source}`).addEventListener("click", event => {
    if (event.detail && hasTouchDrag()) return;
    setRemoteSource(source);
  });
}
function addCurrentRemotePage() {
  if (currentRemoteSource === "project") {
    showMessage("Project Remotes remain available in the Navigator.");
    return;
  }
  const banks = state?.savedBanks || [];
  const capacity = state?.savedBankCapacity || SAVED_BANK_CAPACITY;
  if (banks.filter((bank) => bank.pinned).length >= capacity) {
    showMessage(`All ${capacity} saved page slots are in use. Remove one first.`);
    return;
  }
  command("add-bank");
}

function runHotkey(action) {
  const actions = {
    "play-stop": () => command(state?.transport?.playing ? "transport-stop" : "transport-play"),
    metronome: () => command("transport-metronome"),
    undo: () => command("undo"),
    redo: () => command("redo"),
    "previous-track": () => command("previous-track"),
    "next-track": () => command("next-track"),
    "previous-device": () => command("previous-device"),
    "next-device": () => command("next-device"),
    "previous-page": () => command("previous-page"),
    "next-page": () => command("next-page"),
    "toggle-remote-source": () => setRemoteSource(currentRemoteSource === "project" ? "device" : "project"),
    "add-bank": addCurrentRemotePage,
    "pair-device": () => {
      if (!$("pair-device").open) $("pair-device-open").click();
    },
    "toggle-transport-bar": () => setTransportBarVisibility(!showTransportBar),
    "toggle-remote-controls": () => setRemoteControlsVisibility(!showRemoteControls),
    "toggle-mixer": () => setMixerVisibility(!showMixer),
  };
  actions[action]?.();
}

function setTransportBarVisibility(value) {
  if (setWorkingLayout("showTransportBar", value)) return;
  pendingSettings.set("showTransportBar", value);
  showTransportBar = value;
  setChecked("show-transport-bar", value);
  layoutTransportBar();
  command("set-show-transport-bar", { value: value ? 1 : 0 });
}

function setRemoteControlsVisibility(value) {
  if (setWorkingLayout("showRemoteControls", value)) return;
  pendingSettings.set("showRemoteControls", value);
  showRemoteControls = value;
  setChecked("show-remote-controls", value);
  document.querySelector(".control-bank").hidden = !value;
  layoutTransportBar();
  command("set-show-remote-controls", { value: value ? 1 : 0 });
}

function setMixerVisibility(value) {
  if (setWorkingLayout("showMixer", value)) return;
  pendingSettings.set("showMixer", value);
  showMixer = value;
  setChecked("show-mixer", value);
  renderMixer(state?.mixer);
  savedRenderKey = "";
  renderSavedBanks(state?.savedBanks);
  layoutPanels();
  command("set-show-mixer", { value: value ? 1 : 0 });
}

function setHotkey(actionId, binding) {
  if (binding) {
    for (const action of HOTKEY_ACTIONS) {
      if (action.id !== actionId && hotkeys[action.id] === binding) hotkeys[action.id] = "";
    }
  }
  hotkeys[actionId] = binding;
  saveHotkeys();
  renderHotkeys();
}

function renderHotkeys() {
  const list = $("hotkey-list");
  list.replaceChildren(...HOTKEY_ACTIONS.filter(hotkeyAvailable).map((action) => {
    const row = document.createElement("div");
    row.className = "hotkey-row";
    const label = document.createElement("span");
    label.textContent = action.label;
    const binding = document.createElement("button");
    binding.type = "button";
    binding.className = `hotkey-binding${hotkeys[action.id] ? "" : " unset"}`;
    binding.textContent = formatHotkey(hotkeys[action.id], isMac);
    binding.setAttribute("aria-label", `${action.label} hotkey`);
    binding.addEventListener("click", () => {
      binding.classList.add("listening");
      binding.textContent = "PRESS KEYS";
    });
    binding.addEventListener("blur", () => {
      if (!binding.isConnected) return;
      binding.classList.remove("listening");
      binding.textContent = formatHotkey(hotkeys[action.id], isMac);
    });
    binding.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        binding.blur();
        return;
      }
      if (event.key === "Backspace" || event.key === "Delete") {
        event.preventDefault();
        setHotkey(action.id, "");
        return;
      }
      if (event.key === "Tab") return;
      const nextBinding = hotkeyFromEvent(event);
      if (!nextBinding) return;
      event.preventDefault();
      setHotkey(action.id, nextBinding);
    });
    row.append(label, binding);
    return row;
  }));
}

function hotkeyAvailable({ id }) {
  return !pairedClient || id !== "pair-device";
}

function syncProjectSections(next) {
  const session = next.projectSectionsSession;
  const text = next.projectSections ?? "";
  if (session !== projectSectionsSession) {
    projectSectionsSession = session;
    projectSectionsText = undefined;
    pendingProjectSections = undefined;
  }
  if (pendingProjectSections) {
    if (pendingProjectSections.text === text) {
      pendingProjectSections = undefined;
      projectSectionsText = text;
      return;
    }
    if (next.projectSectionsRevision === pendingProjectSections.revision || text === projectSectionsText) return;
    pendingProjectSections = undefined;
    showMessage("Sections changed on the other screen. Try the edit again.");
  }
  if (text === projectSectionsText) return;
  projectSectionsText = text;
  try {
    const saved = text && readPreset(text);
    projectSections = saved?.kind === "panel" ? saved.preset : emptyProjectSections;
  } catch {
    projectSections = emptyProjectSections;
  }
}

function updateComposition(next, { restyle = false } = {}) {
  const redraw = restyle ? () => render(state ?? offlineState()) : redrawLibraryView;
  if (workingPanel) {
    workingPanel = next;
    selectedPanel = "";
    redraw();
    return true;
  }
  if (!online || !projectSectionsSession) {
    const message = "Update the Bitwig controller to add Sections to the live project.";
    if ($("panel-library").open) libraryMessage(message);
    else showMessage(message);
    return false;
  }
  if (pendingProjectSections) {
    showMessage("Wait for Bitwig to finish saving the previous Sections edit.");
    return false;
  }
  const text = writePreset("panel", { ...next, name: "Project Sections", layout: {} });
  const body = `${projectSectionsSession}\n${text}`;
  if (new Blob([body]).size > maxPresetBytes) {
    showMessage("The project’s Sections are too large to save.");
    return false;
  }
  const request = { text, revision: state?.projectSectionsRevision };
  pendingProjectSections = request;
  projectSections = next;
  redraw();
  const failed = () => {
    if (pendingProjectSections !== request) return;
    pendingProjectSections = undefined;
    projectSectionsText = undefined;
    redraw();
    showMessage("Bitwig didn’t save the project’s Sections.");
  };
  const query = new URLSearchParams({ action: "set-project-sections" });
  if (Number.isInteger(request.revision)) query.set("index", request.revision);
  void fetch(`${BRIDGE}/v1/command?${query}`, { method: "POST", body })
    .then(response => {
      if (!response.ok) failed();
      else setTimeout(failed, 2000);
    }, failed);
  return true;
}

function redrawLibraryView() {
  savedRenderKey = "";
  compositionKey = "";
  render(state ?? offlineState());
}

function pinnedReferences() {
  const order = projectSectionOrder();
  const banks = state?.savedBanks ?? [];
  const pages = banks.filter(bank => bank.pinned && bank.exists).sort((a, b) => (
    order.indexOf(`bank:${a.index}`) - order.indexOf(`bank:${b.index}`)
  )).map(pageReference);
  const seen = new Set();
  return pages.filter(reference => {
    const key = pageKey(reference);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function snapshotPanel() {
  if (workingPanel) return structuredClone(workingPanel);
  const layout = Object.fromEntries(Object.entries(layoutFields).map(([key, id]) => {
    const field = $(id);
    return [key, field.type === "checkbox" ? field.checked : field.value];
  }));
  const claimedPages = new Set(projectSections.groups.flatMap(group => group.pages.map(pageKey)));
  const pages = pinnedReferences().filter(page => !claimedPages.has(pageKey(page)));
  const groups = [...(pages.length ? [{ name: "", pages }] : []), ...projectSections.groups];
  return { layout, controlStyles: structuredClone(controlStyles()), groups: structuredClone(groups) };
}

function presetFileName(kind, preset) {
  const name = preset.name.trim().replace(/[^\p{L}\p{N}._-]+/gu, "-").replace(/^[.-]+|[.-]+$/g, "") || "preset";
  return `${name}.${kind}.json`;
}

function presetId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, "0")).join("");
}

function downloadPreset(kind, preset, contents = writePreset(kind, preset)) {
  const file = new Blob([contents], { type: "application/json" });
  if (file.size > maxPresetBytes) throw new Error("The preset file is too large.");
  const url = URL.createObjectURL(file);
  const link = document.createElement("a");
  link.href = url;
  link.download = presetFileName(kind, preset);
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function libraryMessage(message = "") {
  $("library-message").textContent = message;
}

async function storeLibrary(update) {
  const save = () => {
    const current = readLibrary(localStorage);
    const next = update(current);
    if (!next) return false;
    writeLibrary(localStorage, next);
    library = next;
    return true;
  };
  return navigator.locks ? navigator.locks.request(libraryStorageKey, save) : save();
}

async function saveLibrary(update) {
  try {
    return await storeLibrary(update);
  } catch {
    const message = "Browser storage is unavailable. The preset could not be saved.";
    if ($("panel-library").open) libraryMessage(message);
    else showMessage(message);
    return false;
  }
}

window.addEventListener("storage", event => {
  if (event.storageArea !== localStorage || event.key !== libraryStorageKey) return;
  library = readLibrary(localStorage);
  if (selectedPanel && !library.panels.some(panel => panel.id === selectedPanel)) {
    selectedPanel = "";
    redrawLibraryView();
  }
});

function populateSectionPages() {
  const pages = snapshotPanel().groups.flatMap(group => group.pages);
  const titles = pageTitleParts(pages);
  $("library-page-list").replaceChildren(...pages.map((reference, index) => {
    const label = document.createElement("label");
    const input = document.createElement("input");
    const title = document.createElement("span");
    input.type = "checkbox";
    input.value = JSON.stringify(reference);
    title.textContent = [titles[index].context, titles[index].name].filter(Boolean).join(" · ");
    title.title = titles[index].detail;
    label.append(input, title);
    return label;
  }));
}

function selectedSections() {
  return [...$("library-section-list").querySelectorAll("input:checked")]
    .map(input => sectionChoices[Number(input.value)]);
}

function updateSectionActions() {
  const count = selectedSections().length;
  $("library-add-section").disabled = count === 0;
  $("library-add-section").textContent = count > 1 ? `Add ${count} to Panel` : "Add to Panel";
  $("library-delete-section").disabled = count !== 1 || deletingSection;
  $("library-add-section-hint").textContent = count ? "" : "Check sections to add.";
}

function sectionPresetKey({ name, pages, controlStyles = {} }) {
  return JSON.stringify([name, pages, controlStyles]);
}

function renderSectionBrowser() {
  const entries = [...readLibrary(localStorage).sections.map(preset => ({ preset })), ...folderSections];
  const unique = new Map(entries.map(entry => [sectionPresetKey(entry.preset), entry]));
  sectionChoices = [...unique.values()].sort((a, b) => a.preset.name.localeCompare(b.preset.name));
  const list = $("library-section-list");
  list.replaceChildren(...sectionChoices.map(({ preset, fileName }, index) => {
    const label = document.createElement("label");
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.value = String(index);
    const name = document.createElement("span");
    const count = preset.pages.length;
    name.textContent = `${preset.name} · ${count} ${count === 1 ? "page" : "pages"}`;
    name.title = fileName || preset.name;
    label.append(checkbox, name);
    return label;
  }));
  if (!sectionChoices.length) {
    const empty = document.createElement("p");
    empty.textContent = "No saved sections here.";
    list.append(empty);
  }
  updateSectionActions();
}

async function loadSectionFolder() {
  sectionFolderRequest?.abort();
  sectionFolderRequest = new AbortController();
  const { signal } = sectionFolderRequest;
  const loading = document.createElement("p");
  loading.textContent = "Loading sections…";
  $("library-section-list").replaceChildren(loading);
  updateSectionActions();
  try {
    const response = await fetch(sectionPresetRoute, { signal });
    if (!response.ok) throw new Error("Could not open the section-presets folder.");
    const names = (await response.text()).split("\n").filter(Boolean);
    const files = await Promise.allSettled(names.map(async fileName => {
      const file = await fetch(`${sectionPresetRoute}/${encodeURIComponent(fileName)}`, { signal });
      if (!file.ok) return null;
      const { kind, preset } = readPreset(await file.text());
      return kind === "section" ? { preset, fileName, version: file.headers.get("ETag") } : null;
    }));
    if (signal.aborted) return;
    folderSections = files.flatMap(file => file.status === "fulfilled" && file.value ? [file.value] : []);
  } catch {
    if (signal.aborted) return;
    folderSections = [];
    libraryMessage("Could not open the section-presets folder.");
  }
  renderSectionBrowser();
}

function openPresetDialog(mode) {
  const adding = mode === "add-section";
  const savingSection = mode === "save-section";
  const panel = mode === "save-panel";
  const dialog = $("panel-library");
  presetDialogMode = mode;
  $("library-title").textContent = panel ? "Save as Panel Preset" : "Sections";
  $("library-section-modes").hidden = panel;
  $("library-add-section-open").setAttribute("aria-pressed", String(adding));
  $("library-save-section-open").setAttribute("aria-pressed", String(savingSection));
  $("library-add-view").hidden = !adding;
  $("library-add-section-action").hidden = !adding;
  $("library-add-section-hint").hidden = !adding;
  $("library-save").hidden = adding;
  $("library-save-action").hidden = adding;
  $("library-pages").hidden = !savingSection;
  $("library-live-row").hidden = !panel;
  $("library-save-button").textContent = savingSection ? "Save as Section" : "Save as Panel Preset";
  libraryMessage();
  if (!dialog.open) {
    $("library-name").value = "";
    if (panel) {
      $("library-show-remote-controls").checked = showRemoteControls;
    } else {
      loadSectionFolder();
      populateSectionPages();
    }
    dialog.showModal();
    $(panel ? "library-name" : "library-add-section-open").focus();
  }
  updateSectionSaveAction();
}

function updateSectionSaveAction() {
  const pages = $("library-page-list");
  const hasPages = Boolean(pages.querySelector("input"));
  $("library-select-pages").disabled = !hasPages;
  $("library-select-pages").textContent = hasPages && !pages.querySelector("input:not(:checked)") ? "Clear All" : "Select All";
  $("library-save-button").disabled = presetDialogMode === "save-section" &&
    (savingSectionFile || !pages.querySelector("input:checked"));
}

async function canSwitchPanel() {
  if (!workingPanel || selectedPanel) return true;
  const dialog = $("panel-switch-confirm");
  dialog.returnValue = "";
  dialog.showModal();
  await new Promise(resolve => dialog.addEventListener("close", resolve, { once: true }));
  return dialog.returnValue === "switch";
}

function switchPanel(panel) {
  workingPanel = panel ? structuredClone(panel) : null;
  selectedPanel = panel?.id ?? "";
  redrawLibraryView();
}

function positionPanelPickerMenu() {
  const picker = $("panel-picker");
  const menu = $("panel-picker-menu");
  const rect = picker.getBoundingClientRect();
  menu.style.left = `${Math.max(6, Math.min(rect.left, window.innerWidth - 246))}px`;
  menu.style.top = showTransportBar ? `${rect.bottom + 4}px` : "";
  menu.style.bottom = showTransportBar ? "" : `${window.innerHeight - rect.top + 8}px`;
}

$("panel-picker-menu").addEventListener("beforetoggle", event => {
  const isOpen = event.newState === "open";
  const picker = $("panel-picker");
  picker.setAttribute("aria-expanded", String(isOpen));
  if (!isOpen) return;
  const menu = event.currentTarget;
  positionPanelPickerMenu();
  const activeId = selectedPanel || (workingPanel ? null : "");
  $("panel-picker-options").replaceChildren(...[{ id: "", name: PROJECT_LAYOUT_LABEL }, ...readLibrary(localStorage).panels].map(panel => {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = panel.name;
    if (!panel.id) button.title = PROJECT_LAYOUT_HELP;
    if (activeId === panel.id) button.setAttribute("aria-current", "true");
    button.addEventListener("click", async () => {
      menu.hidePopover();
      picker.focus();
      if (activeId !== panel.id && await canSwitchPanel()) switchPanel(panel.id ? panel : null);
    });
    if (!panel.id) return button;
    const row = document.createElement("div");
    row.className = "panel-preset-row";
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "panel-preset-delete";
    remove.textContent = "×";
    remove.title = `Delete saved Panel ${panel.name}`;
    remove.setAttribute("aria-label", remove.title);
    remove.addEventListener("click", async () => {
      if (!window.confirm(`Delete “${panel.name}” from Saved Panels?`)) return;
      if (!await saveLibrary(current => ({ ...current, panels: current.panels.filter(item => item.id !== panel.id) }))) return;
      closePanelPicker();
      picker.focus();
      if (selectedPanel === panel.id) {
        selectedPanel = "";
        redrawLibraryView();
      }
    });
    row.append(button, remove);
    return row;
  }));
  $("library-export-panel").hidden = !selectedPanel;
});
window.addEventListener("resize", () => {
  if ($("panel-picker-menu").matches(":popover-open")) positionPanelPickerMenu();
});
function closePanelPicker() {
  const menu = $("panel-picker-menu");
  if (menu.matches(":popover-open")) menu.hidePopover();
}

$("panel-scroll").addEventListener("scroll", closePanelPicker, { passive: true });
window.addEventListener("beforeunload", event => {
  if (!workingPanel || selectedPanel) return;
  event.preventDefault();
  event.returnValue = true;
});
$("sections-open").addEventListener("click", () => openPresetDialog("add-section"));
const presetDialog = $("panel-library");
let backdropPointer;
function isSectionsBackdrop(event) {
  if (event.target !== presetDialog || presetDialogMode === "save-panel") return false;
  const bounds = presetDialog.getBoundingClientRect();
  return event.clientX < bounds.left || event.clientX > bounds.right ||
    event.clientY < bounds.top || event.clientY > bounds.bottom;
}
presetDialog.addEventListener("pointerdown", event => {
  backdropPointer = event.button === 0 && isSectionsBackdrop(event) ? event.pointerId : undefined;
});
presetDialog.addEventListener("pointerup", event => {
  if (backdropPointer === event.pointerId && isSectionsBackdrop(event)) presetDialog.close();
  backdropPointer = undefined;
});
presetDialog.addEventListener("close", () => {
  backdropPointer = undefined;
  sectionFolderRequest?.abort();
});
$("library-add-section-open").addEventListener("click", () => openPresetDialog("add-section"));
$("library-save-section-open").addEventListener("click", () => openPresetDialog("save-section"));
$("library-save-panel-open").addEventListener("click", () => {
  $("panel-picker-menu").hidePopover();
  $("panel-picker").focus();
  openPresetDialog("save-panel");
});
$("library-page-list").addEventListener("change", updateSectionSaveAction);
$("library-select-pages").addEventListener("click", () => {
  const pages = $("library-page-list");
  const select = Boolean(pages.querySelector("input:not(:checked)"));
  for (const input of pages.querySelectorAll("input")) input.checked = select;
  updateSectionSaveAction();
});
$("library-section-list").addEventListener("change", updateSectionActions);

$("library-delete-section").addEventListener("click", async () => {
  const selected = selectedSections();
  if (selected.length !== 1 || deletingSection) return;
  const [entry] = selected;
  if (!window.confirm(`Delete “${entry.preset.name}” from Saved Sections?`)) return;
  libraryMessage();
  if (entry.fileName) {
    deletingSection = true;
    updateSectionActions();
    try {
      const headers = entry.version ? { "If-Match": entry.version } : {};
      const response = await fetch(`${sectionPresetRoute}/${encodeURIComponent(entry.fileName)}`, { method: "DELETE", headers });
      if (response.status === 405 || response.status === 428) {
        return libraryMessage("Reload the Performance Panel extension in Bitwig, then reopen Saved Sections.");
      }
      if (response.status === 412) {
        void loadSectionFolder();
        return libraryMessage("This Section changed. Check the refreshed list before deleting it.");
      }
      if (!response.ok && response.status !== 404) throw new Error();
      folderSections = folderSections.filter(item => item.fileName !== entry.fileName);
    } catch {
      libraryMessage("Could not delete the saved Section.");
      return;
    } finally {
      deletingSection = false;
      updateSectionActions();
    }
  } else if (!await saveLibrary(current => ({
    ...current, sections: current.sections.filter(item => sectionPresetKey(item) !== sectionPresetKey(entry.preset)),
  }))) return;
  if (!presetDialog.open) return;
  if (entry.fileName) void loadSectionFolder();
  else renderSectionBrowser();
  if (presetDialogMode === "add-section") $("library-add-section-open").focus();
});

$("library-add-section").addEventListener("click", () => {
  const sections = selectedSections().map(({ preset }) => preset);
  if (!sections.length) return;
  const composed = sections.reduce(addSection, activeComposition());
  if (sections.reduce(addSection, snapshotPanel()).groups.flatMap(group => group.pages).length > SAVED_BANK_CAPACITY) {
    return libraryMessage(`A panel can hold up to ${SAVED_BANK_CAPACITY} pages.`);
  }
  if (!updateComposition(composed)) return;
  $("panel-library").close();
});
$("library-open-panel").addEventListener("click", () => {
  $("panel-picker-menu").hidePopover();
  $("library-panel-file").click();
});
$("library-panel-file").addEventListener("change", async event => {
  const file = event.currentTarget.files[0];
  event.currentTarget.value = "";
  if (!file) return;
  try {
    if (file.size > maxPresetBytes) throw new Error("The preset file is too large.");
    const { kind, preset } = readPreset(await file.text());
    if (kind !== "panel") throw new Error("Choose a panel preset file.");
    if (!await canSwitchPanel()) return;
    const imported = { ...preset, id: presetId() };
    if (!await saveLibrary(current => {
      const names = new Set(current.panels.map(item => item.name.toLowerCase()));
      for (let number = 2; names.has(imported.name.toLowerCase()); number++) {
        const suffix = ` (${number})`;
        imported.name = preset.name.slice(0, 64 - suffix.length) + suffix;
      }
      return { ...current, panels: [...current.panels, imported] };
    })) return;
    switchPanel(imported);
  } catch (error) {
    const message = error instanceof SyntaxError ? "This file isn’t valid JSON." : error.message;
    showMessage(message);
  }
});
$("library-export-panel").addEventListener("click", () => {
  const preset = library.panels.find(item => item.id === selectedPanel);
  if (!preset) return;
  try { downloadPreset("panel", preset); }
  catch (error) { showMessage(error.message); }
});
$("library-save").addEventListener("submit", async event => {
  event.preventDefault();
  const name = $("library-name").value.trim();
  if (!name) return libraryMessage("Enter a name.");
  const savingSection = presetDialogMode === "save-section";
  const id = presetId();
  const pages = [...$("library-pages").querySelectorAll("input:checked")].map(input => JSON.parse(input.value));
  if (savingSection && !pages.length) return libraryMessage("Choose at least one pinned page.");
  const preset = savingSection ? { id, name, pages, controlStyles: stylesForPages(controlStyles(), pages) }
    : { ...snapshotPanel(), id, name };
  if (!savingSection) preset.layout.showRemoteControls = $("library-show-remote-controls").checked;
  const kind = savingSection ? "section" : "panel";
  let contents;
  try {
    contents = writePreset(kind, preset);
    if (new Blob([contents]).size > maxPresetBytes) throw new Error("The preset file is too large.");
  } catch (error) {
    return libraryMessage(error.message);
  }
  if (savingSection) {
    if (savingSectionFile) return;
    savingSectionFile = true;
    updateSectionSaveAction();
    try {
      const fileName = presetFileName("section", preset);
      const response = await fetch(`${sectionPresetRoute}/${encodeURIComponent(fileName)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: contents,
      });
      if (response.status === 409) return libraryMessage("A section file already uses that name.");
      if (!response.ok) throw new Error();
    } catch {
      return libraryMessage("Could not save to the section-presets folder.");
    } finally {
      savingSectionFile = false;
      updateSectionSaveAction();
    }
  } else {
    if (!await saveLibrary(current => {
      if (current.panels.some(item => item.name.toLowerCase() === name.toLowerCase())) {
        libraryMessage("That name is already in use.");
        return null;
      }
      return { ...current, panels: [...current.panels, preset] };
    })) return;
    downloadPreset(kind, preset, contents);
    if (workingPanel) switchPanel(preset);
  }
  $("panel-library").close();
});
$("panel-skin").addEventListener("change", async event => {
  const skin = event.currentTarget.value;
  if (!await saveLibrary(current => ({ ...current, skin }))) {
    showMessage("Browser storage is unavailable.");
  }
  if (online && typeof state?.settings?.panelSkin === "string") {
    const selection = { skin, sent: false };
    skinSelection = selection;
    const failed = () => {
      if (skinSelection !== selection) return;
      skinSelection = undefined;
      redrawLibraryView();
      showMessage("Bitwig didn’t save the skin.");
    };
    skinWrites = skinWrites.then(async () => {
      if (skinSelection !== selection) return;
      try {
        await command("set-panel-skin", { text: skin });
        selection.sent = true;
        setTimeout(failed, 2000);
      } catch {
        failed();
      }
    });
  }
  redrawLibraryView();
});
function setWorkingLayout(key, value) {
  if (!workingPanel) return false;
  workingPanel.layout[key] = value;
  selectedPanel = "";
  redrawLibraryView();
  return true;
}

for (const [key, id] of Object.entries(layoutFields)) {
  $(id).addEventListener("change", event => {
    if (!workingPanel) return;
    event.stopImmediatePropagation();
    const field = event.currentTarget;
    setWorkingLayout(key, field.type === "checkbox" ? field.checked : field.value);
  }, { capture: true });
}

$("save-bank").addEventListener("click", addCurrentRemotePage);
$("settings-toggle").addEventListener("click", () => {
  const menu = $("settings-menu");
  const open = menu.hidden;
  menu.hidden = !open;
  $("settings-toggle").setAttribute("aria-expanded", String(open));
});
$("touch-test-open").addEventListener("click", () => {
  closeSettings();
  openTouchTest(() => state?.build);
});
$("hotkeys-open").addEventListener("click", () => {
  closeSettings();
  renderHotkeys();
  $("hotkey-dialog").showModal();
});
$("hotkeys-close").addEventListener("click", () => $("hotkey-dialog").close());
$("hotkeys-done").addEventListener("click", () => $("hotkey-dialog").close());
$("hotkeys-reset").addEventListener("click", () => {
  hotkeys = defaultHotkeys();
  saveHotkeys();
  renderHotkeys();
});
$("hotkey-dialog").addEventListener("click", (event) => {
  if (event.target === $("hotkey-dialog")) $("hotkey-dialog").close();
});
$("bank-view").addEventListener("change", (event) => {
  bankView = event.currentTarget.value;
  pendingSettings.set("bankView", bankView);
  document.documentElement.dataset.bankLayout = bankView === "linear" ? "linear" : "rectangular";
  document.documentElement.dataset.bankSize = bankView === "linear"
    ? "large"
    : bankView === "grid" ? "medium" : "small";
  command("set-bank-view", { value: ["linear", "grid", "compact"].indexOf(bankView) });
});
$("panel-title-setting").addEventListener("change", (event) => {
  command("set-panel-title", { text: event.currentTarget.value });
});
$("panel-subtitle-setting").addEventListener("change", (event) => {
  command("set-panel-subtitle", { text: event.currentTarget.value });
});
$("transport-play").addEventListener("click", () => command("transport-play"));
$("transport-stop").addEventListener("click", () => command("transport-stop"));
$("transport-undo").addEventListener("click", () => command("undo"));
$("transport-redo").addEventListener("click", () => command("redo"));
$("transport-record").addEventListener("click", () => command("transport-record"));
$("transport-loop").addEventListener("click", () => command("transport-loop"));
$("transport-metronome").addEventListener("click", () => command("transport-metronome"));
$("transport-tempo").addEventListener("change", (event) => {
  command("set-tempo", { value: event.currentTarget.value });
});
$("use-track-color").addEventListener("change", (event) => {
  const value = event.currentTarget.checked;
  pendingSettings.set("useTrackColor", value);
  command("set-use-track-color", { value: value ? 1 : 0 });
});
$("show-transport-bar").addEventListener("change", (event) => {
  setTransportBarVisibility(event.currentTarget.checked);
});
$("show-remote-controls").addEventListener("change", (event) => {
  setRemoteControlsVisibility(event.currentTarget.checked);
});
$("remote-controls-position").addEventListener("change", (event) => {
  const position = event.currentTarget.value;
  pendingSettings.set("remoteControlsPosition", position);
  currentRemoteControlsPosition = position;
  layoutPanels();
  command("set-remote-controls-position", { value: position === "bottom" ? 1 : 0 });
});
$("show-mixer").addEventListener("change", (event) => {
  setMixerVisibility(event.currentTarget.checked);
});
$("mixer-placement").addEventListener("change", (event) => {
  const position = event.currentTarget.value;
  pendingSettings.set("mixerPosition", position);
  currentMixerPosition = position;
  mixerRenderKey = "";
  savedRenderKey = "";
  renderMixer(state?.mixer);
  renderSavedBanks(state?.savedBanks);
  layoutPanels();
  command("set-mixer-position", { value: ["top", "mid", "bottom", "banks"].indexOf(position) });
});
$("mixer-width").addEventListener("change", (event) => {
  const width = event.currentTarget.value;
  pendingSettings.set("mixerWidth", width);
  currentMixerWidth = width;
  mixerRenderKey = "";
  savedRenderKey = "";
  renderMixer(state?.mixer);
  renderSavedBanks(state?.savedBanks);
  command("set-mixer-width", { value: ["full", "half", "quarter"].indexOf(width) });
});
$("mixer-add-track").addEventListener("click", () => command("add-mixer-track"));
$("mixer-add-all").addEventListener("click", () => command("add-mixer-all"));
$("exclusive-solo").addEventListener("change", (event) => {
  const value = event.currentTarget.checked;
  pendingSettings.set("exclusiveSolo", value);
  command("set-exclusive-solo", { value: value ? 1 : 0 });
});
$("include-groups").addEventListener("change", (event) => {
  const value = event.currentTarget.checked;
  pendingSettings.set("includeGroups", value);
  command("set-include-groups", { value: value ? 1 : 0 });
});
$("include-effect-tracks").addEventListener("change", (event) => {
  const value = event.currentTarget.checked;
  pendingSettings.set("includeEffectTracks", value);
  command("set-include-effect-tracks", { value: value ? 1 : 0 });
});
$("include-master-track").addEventListener("change", (event) => {
  const value = event.currentTarget.checked;
  pendingSettings.set("includeMasterTrack", value);
  command("set-include-master-track", { value: value ? 1 : 0 });
});
function closeSettings() {
  if ($("settings-menu").hidden) return;
  $("settings-menu").hidden = true;
  $("settings-toggle").setAttribute("aria-expanded", "false");
}
document.addEventListener("pointerdown", (event) => {
  if (event.target.closest("#settings-menu, #settings-toggle")) return;
  closeSettings();
});
// Pointer events inside the same-origin faceplates stay in their own document.
document.addEventListener("load", (event) => {
  if (!event.target.matches?.("iframe.roids-faceplate")) return;
  event.target.contentDocument?.addEventListener("pointerdown", () => {
    closeSettings();
    closePanelPicker();
  }, { capture: true });
}, { capture: true });
document.addEventListener("keydown", (event) => {
  const target = event.target;
  if (target instanceof HTMLElement
      && (target.matches("input, select, textarea, button") || target.isContentEditable)) return;
  if (event.repeat || $("hotkey-dialog").open || $("panel-library").open) return;
  const binding = hotkeyFromEvent(event);
  if (!binding) return;
  const action = HOTKEY_ACTIONS.find(action => hotkeyAvailable(action) && hotkeys[action.id] === binding);
  if (!action) return;
  event.preventDefault();
  runHotkey(action.id);
});
compactToolbar.addEventListener("change", layoutTransportBar);
if (pairedClient) compactPairedToolbar.addEventListener("change", layoutTransportBar);
window.addEventListener("resize", () => {
  if (currentMixerPosition !== "banks") return;
  savedRenderKey = "";
  renderSavedBanks(state?.savedBanks);
});
setupPairing();
if (pairedClient) {
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) void poll();
  });
  window.addEventListener("pageshow", event => {
    if (event.persisted) void poll();
  });
}
poll();

export { clamp };
