// A hardware skin needs a stable id, a picker label, and a stylesheet scoped
// to :root[data-skin="its-id"]. Both the panel shell and hardware frame load it.
export const defaultSkin = { id: "bw-default", label: "BW-Default", renderer: "default" };
export const skins = [
  defaultSkin,
  { id: "airy", label: "Airy", renderer: "hardware", stylesheet: "airy.css" },
  { id: "onda", label: "BPP Onda", renderer: "hardware", stylesheet: "onda.css", knobsOnly: true },
  { id: "ch-101", label: "CH-101", renderer: "hardware", stylesheet: "ch-101.css" },
  { id: "joop", label: "Joop", renderer: "hardware", stylesheet: "joop.css", toggleReadout: true },
  { id: "june-10", label: "June-10", renderer: "hardware", stylesheet: "june-10.css", sectionColors: 2 },
  { id: "mugi", label: "Mügi", renderer: "hardware", stylesheet: "mugi.css", sectionColors: 3 },
  { id: "pozitron", label: "Pozitron", renderer: "hardware", stylesheet: "pozitron.css" },
  { id: "bw-roids", label: "Roids", renderer: "hardware" },
  { id: "sorda", label: "Sorda", renderer: "hardware", stylesheet: "sorda.css" },
];

export function skinById(id) {
  return skins.find(skin => skin.id === id);
}

export function controlStyleForSkin(skin, style) {
  return skin.knobsOnly && style === "fader" ? "knob" : style;
}

export function storedSkinId(value) {
  if (value === "BW-Roids") return "bw-roids";
  if (value === "Warm Analog") return "mugi";
  return skins.find(skin => skin.id === value || skin.label === value)?.id ?? defaultSkin.id;
}

export function applySkin(document, skin) {
  const { documentElement, head } = document;
  const existing = document.getElementById("skin-stylesheet");
  const href = skin.stylesheet ? new URL(skin.stylesheet, import.meta.url).href : undefined;
  if (documentElement.dataset.skin === skin.id && existing?.href === href) return;
  documentElement.dataset.skin = skin.id;
  if (!skin.stylesheet) {
    existing?.remove();
    return;
  }

  const link = document.createElement("link");
  link.id = "skin-stylesheet";
  link.rel = "stylesheet";
  link.href = href;
  if (existing) existing.replaceWith(link);
  else head.append(link);
}
