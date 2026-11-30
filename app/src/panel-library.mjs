import { defaultSkin, storedSkinId } from "../skins/catalog.mjs";

export const libraryStorageKey = "bpp-panel-library-v1";
export const maxPresetBytes = 256 * 1024;
const presetFormat = "bitwig-performance-panel";

export function readLibrary(storage) {
  try {
    const saved = JSON.parse(storage.getItem(libraryStorageKey));
    if (Array.isArray(saved?.panels) && Array.isArray(saved?.sections)) {
      return { ...saved, skin: storedSkinId(saved.skin) };
    }
  } catch { /* Start with an empty library if browser storage is unavailable. */ }
  return { skin: defaultSkin.id, panels: [], sections: [] };
}

export function writeLibrary(storage, library) {
  storage.setItem(libraryStorageKey, JSON.stringify(library));
}

export function pageReference(bank) {
  return {
    track: bank.trackPath || bank.track,
    device: bank.device,
    page: bank.page,
    controls: (bank.remotePages?.find(page => page.offset === 0)?.remotes ?? bank.remotes ?? [])
      .filter(control => control.exists !== false)
      .map(({ index, name }) => [index, name]),
  };
}

export function pageKey(reference) {
  return JSON.stringify([reference.track, reference.device, reference.page, reference.controls]);
}

export function remoteWriteToken(selected) {
  return selected?.source === "project" && selected.pageIndex
    ? `project:${selected.pageIndex}` : selected?.pinToken ?? "";
}

export function devicePageStyleKey(reference, token, banks = [], styles) {
  const key = pageKey(reference);
  if (!token) return key;
  const instance = JSON.stringify(["device-instance", key, token]);
  const ambiguous = banks.some(bank => bank.pinned && bank.exists && bank.pinToken &&
    bank.pinToken !== token && pageKey(pageReference(bank)) === key);
  return ambiguous || styles?.[instance] ? instance : key;
}

export function livePageStyleKeys(state, { scope, controls }, styles) {
  const legacyKey = JSON.stringify(["live", scope, controls]);
  const selected = state?.selected;
  if (selected?.source !== "device" || !selected.page || !controls.length) return { key: legacyKey, legacyKey };

  const pin = selected.pinToken && state.savedBanks?.find(bank =>
    bank.pinned && bank.exists && bank.pinToken === selected.pinToken);
  const track = selected.trackPath || (pin && pageReference(pin).track);
  if (!track) return { key: legacyKey, legacyKey };
  const reference = { track, device: selected.device, page: selected.page, controls };
  const key = devicePageStyleKey(reference, selected.pinToken, state.savedBanks, styles);
  return { key, legacyKey };
}

export function migrateLivePageStyles(styles, { key, legacyKey }) {
  if (key === legacyKey || !styles?.[legacyKey]) return styles;
  const next = { ...styles, [key]: { ...styles[legacyKey], ...styles[key] } };
  delete next[legacyKey];
  return next;
}

export function resolvePinnedPage(reference, banks, [index, token] = []) {
  const bank = banks.find(candidate => candidate.index === index && candidate.pinned && candidate.exists);
  if (!bank || (token && bank.pinToken !== token)) return null;
  return pageKey(pageReference(bank)) === pageKey(reference) ? bank : null;
}

export function trackPathParts(track) {
  const parts = (track ?? "").split(" / ").map(part => part.trim()).filter(Boolean);
  return parts.length > 1 && parts[0] === "Project" ? parts.slice(1) : parts;
}

export function pageTitleParts(references) {
  const paths = references.map(({ track }) => trackPathParts(track));
  const pathsByTrack = new Map();
  for (const path of paths) {
    const track = path.at(-1);
    if (!pathsByTrack.has(track)) pathsByTrack.set(track, new Set());
    pathsByTrack.get(track).add(path.join(" / "));
  }
  return references.map(({ device, page }, index) => {
    const path = paths[index];
    const track = path.at(-1);
    const group = pathsByTrack.get(track).size > 1 ? path.join(" › ") : track;
    const distinctDevice = device?.trim().toLowerCase() !== track?.toLowerCase() ? device : "";
    const name = page || "Remote Controls";
    return {
      trackLabel: group || "",
      deviceLabel: distinctDevice || "",
      context: [group, distinctDevice].filter(Boolean).join(" · "),
      name,
      detail: [...path, distinctDevice, name].filter(Boolean).join(" · "),
    };
  });
}

export function resolvePage(reference, banks) {
  const key = pageKey(reference);
  const matches = banks.filter(bank => bank.pinned && bank.exists && pageKey(pageReference(bank)) === key);
  const first = matches[0];
  const bank = matches.length === 1 || (first?.pinToken && matches.every(bank => bank.pinToken === first.pinToken))
    ? first : null;
  return { bank, candidates: matches.length };
}

export function matchPage(reference, banks) {
  return resolvePage(reference, banks).bank;
}

export function editPanelPages(panel, groupIndex, pageIndex, replacement) {
  const groups = panel.groups.map((group, index) => {
    if (index !== groupIndex) return group;
    const pages = group.pages.flatMap((page, slot) =>
      slot === pageIndex ? replacement ? [replacement] : [] : [page]);
    return { ...group, pages };
  }).filter(group => group.pages.length);
  return { ...panel, groups, controlStyles: stylesForPages(panel.controlStyles, groups.flatMap(group => group.pages)) };
}

export function swapPanelPages(panel, sourceKey, targetKey) {
  if (sourceKey === targetKey) return panel;
  const [fromGroup, fromIndex] = sourceKey.split(":").map(Number);
  const [toGroup, toIndex] = targetKey.split(":").map(Number);
  const from = panel.groups[fromGroup]?.pages[fromIndex];
  const to = panel.groups[toGroup]?.pages[toIndex];
  if (!from || !to) return panel;
  const groups = panel.groups.map((group, index) => {
    if (index !== fromGroup && index !== toGroup) return group;
    const pages = [...group.pages];
    if (index === fromGroup) pages[fromIndex] = to;
    if (index === toGroup) pages[toIndex] = from;
    return { ...group, pages };
  });
  return { ...panel, groups };
}

const isRecord = value => value !== null && typeof value === "object" && !Array.isArray(value);
const isText = (value, limit) => typeof value === "string" && value.length <= limit;
const layoutOptions = {
  bankView: ["linear", "grid", "compact"],
  mixerPosition: ["top", "mid", "bottom", "banks"],
  mixerWidth: ["full", "half", "quarter"],
  remoteControlsPosition: ["top", "bottom"],
};
const layoutFlags = ["showMixer", "showRemoteControls", "showTransportBar", "useTrackColor"];

function cleanLayout(layout) {
  if (!isRecord(layout)) throw new Error("The panel is missing its layout.");
  const clean = Object.fromEntries(layoutFlags.filter(key => typeof layout[key] === "boolean").map(key => [key, layout[key]]));
  for (const [key, options] of Object.entries(layoutOptions)) {
    if (options.includes(layout[key])) clean[key] = layout[key];
  }
  for (const key of ["panelTitle", "panelSubtitle"]) {
    if (isText(layout[key], 128)) clean[key] = layout[key];
  }
  return clean;
}

function cleanGroup(group, allowUnnamed = false) {
  if (!isRecord(group) || !isText(group.name, 128) || (!allowUnnamed && !group.name.trim()) || !Array.isArray(group.pages)) {
    throw new Error("A section is missing its name or pages.");
  }
  if (group.pages.length > 32) throw new Error("A section can hold up to 32 pages.");
  const pages = group.pages.map(ref => {
    if (!isRecord(ref) || !["track", "device", "page"].every(key => isText(ref[key], 512)) ||
        !Array.isArray(ref.controls) || ref.controls.length > 8 ||
        !ref.controls.every(pair => Array.isArray(pair) && pair.length === 2 &&
          Number.isInteger(pair[0]) && pair[0] >= 0 && pair[0] < 8 && isText(pair[1], 256)) ||
        new Set(ref.controls.map(([slot]) => slot)).size !== ref.controls.length) {
      throw new Error("A Remote Controls page has invalid labels or slots.");
    }
    const { track, device, page, controls } = ref;
    return { track, device, page, controls };
  });
  return { name: group.name.trim(), pages };
}

function cleanPreset(kind, preset) {
  if (!isRecord(preset) || !isText(preset.name, 64) || !preset.name.trim()) {
    throw new Error("The preset needs a name.");
  }
  let clean;
  if (kind === "section") {
    clean = cleanGroup(preset);
    if (!clean.pages.length) throw new Error("A section needs at least one page.");
  } else {
    if (kind !== "panel" || !Array.isArray(preset.groups) || preset.groups.length > 32) {
      throw new Error("The panel has an invalid section list.");
    }
    const groups = preset.groups.map(group => cleanGroup(group, true));
    if (groups.flatMap(group => group.pages).length > 32) throw new Error("A panel can hold up to 32 pages.");
    clean = { name: preset.name.trim(), layout: cleanLayout(preset.layout), groups };
  }
  const pages = kind === "panel" ? clean.groups.flatMap(group => group.pages) : clean.pages;
  clean.controlStyles = Object.fromEntries(pages.flatMap(page => {
    const key = pageKey(page);
    const styles = preset.controlStyles?.[key];
    if (!isRecord(styles)) return [];
    const slots = Object.fromEntries(page.controls.flatMap(([slot]) =>
      ["knob", "fader"].includes(styles[slot]) ? [[slot, styles[slot]]] : []));
    return Object.keys(slots).length ? [[key, slots]] : [];
  }));
  return clean;
}

export function readPreset(text) {
  const file = JSON.parse(text);
  if (file?.format !== presetFormat || file.version !== 1 || !["panel", "section"].includes(file.kind)) {
    throw new Error("Choose a Performance Panel preset file.");
  }
  return { kind: file.kind, preset: cleanPreset(file.kind, file.preset) };
}

export function writePreset(kind, preset) {
  return JSON.stringify({ format: presetFormat, version: 1, kind, preset: cleanPreset(kind, preset) }, null, 2) + "\n";
}

export function addSection(panel, section) {
  const used = new Set(section.pages.map(pageKey));
  const groups = panel.groups.map(group => ({ ...group, pages: group.pages.filter(page => !used.has(pageKey(page))) }));
  const composed = { ...panel, groups: [...groups.filter(group => group.pages.length), structuredClone(section)] };
  if (panel.controlStyles || section.controlStyles) {
    composed.controlStyles = { ...panel.controlStyles, ...structuredClone(section.controlStyles) };
  }
  return composed;
}

export function stylesForPages(styles, pages) {
  return Object.fromEntries(pages.map(pageKey).filter(key => styles?.[key]).map(key => [key, styles[key]]));
}

export function withControlStyle(styles, key, slot, style) {
  const next = { ...styles };
  const page = { ...next[key] };
  if (style === "auto") delete page[slot];
  else page[slot] = style;
  if (Object.keys(page).length) next[key] = page;
  else delete next[key];
  return next;
}
