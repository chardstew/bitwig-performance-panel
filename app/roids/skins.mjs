const filter = ["High-pass", "Cutoff", "Reso", "Non-lin", "AnlgMod", "Env Mod", "LFO Mod", "Keytrack"];
const adsr = ["Attack", "Decay", "Sustain", "Release"];
export const keypadCapacity = 25;

export function keypadColumns(count) {
  return count <= 3 ? count : Math.ceil(Math.sqrt(count));
}

export const joop = {
  title: "Joop",
  device: "JOOP",
  sections: [
    { title: "LFO / Mod", page: "LFO/MOD", rows: [
      { controls: ["LFO Rate", "LFO Wave", "X-Mod", "Analog"], slots: [0, 1, 4, 5], kind: "dial" },
      { controls: ["O1 LFO", "01 Env", "O2 LFO", "O2 Env"], labels: { "01 Env": "O1 Env" }, slots: [2, 3, 6, 7], kind: "fader" },
    ] },
    { title: "Oscillators", page: "VCO 1 & 2", rows: [
      { label: "VCO 1", controls: ["O1 Wave", "Pitch", "X-Mod", "O1 Level"], kind: "dial" },
      { label: "VCO 2", controls: ["O2 Wave", "Pitch", "Detune", "O2 Level"], offset: 4, kind: "dial" },
    ] },
    { title: "HPF / VCF", page: "HPF/VCF", rows: [
      { controls: filter.slice(0, 4), emphasis: [1, 2], kind: "fader" },
      { controls: filter.slice(4), offset: 4, kind: "dial" },
    ] },
    { title: "Envelopes", page: "ENV 1 & 2", rows: [
      { label: "ENV 1", controls: adsr, kind: "fader" },
      { label: "ENV 2", controls: adsr, offset: 4, kind: "fader" },
    ] },
    { title: "Perform", page: "PERFORM", performance: true, rows: [
      { controls: ["Cutoff", "Reso", "High-pass", "Rel 1/2", "LFO Rate", "LFO Pitch", "LFO Filt", "X-Mod"], kind: "dial" },
    ] },
  ],
};

export function resolveSkin(skin, banks) {
  const candidates = new Map();
  for (const bank of banks) {
    if (!bank.pinned || !bank.exists || bank.device !== skin.device || !bank.trackPath) continue;
    const key = bank.trackPath;
    if (!candidates.has(key)) candidates.set(key, []);
    candidates.get(key).push(bank);
  }

  const matches = [];
  for (const [target, targetBanks] of candidates) {
    const pages = new Map();
    for (const section of skin.sections) {
      const matching = targetBanks.filter(bank => bank.page === section.page);
      if (matching.length === 1) pages.set(section.page, matching[0]);
    }
    if (pages.size === skin.sections.length) matches.push({ target, pages });
  }
  return matches.length === 1 ? matches[0] : null;
}

export function resolveControl(match, page, slot, name) {
  const bank = match?.pages.get(page);
  const remotes = bank?.remotePages?.find(candidate => candidate.offset === 0)?.remotes ?? bank?.remotes;
  const remote = remotes?.find(control => control.index === slot);
  if (!remote?.exists || remote.name !== name) return null;
  return { bank: bank.index, remote };
}

export function genericFaceplate(pages) {
  const faderNames = /(?:^|\s)(?:level|volume|gain|attack|decay|sustain|release|cutoff|mix)(?:$|\s)/i;
  return {
    title: pages[0]?.device || "Remote Controls",
    sections: pages.map((reference, index) => ({
      title: reference.page,
      page: String(index),
      rows: [reference.controls].filter(row => row.length).map(row => ({
        controls: row.map(([, name]) => name),
        slots: row.map(([slot]) => slot),
        faders: row.filter(([, name]) => faderNames.test(name)).map(([slot]) => slot),
        kind: "dial",
      })),
    })),
  };
}


export function liveFaceplateSource(state) {
  const selected = state?.selected ?? {};
  const page = state?.remotePages?.find(candidate => candidate.offset === 0);
  const remotes = page?.available === false ? [] : (page?.remotes ?? state?.remotes ?? []);
  const scope = [selected.source, selected.page, selected.pageIndex];
  if (selected.source !== "project") scope.push(selected.track, selected.trackIndex, selected.device, selected.deviceIndex);
  const controls = remotes.filter(remote => remote.exists !== false && remote.name).map(remote => [remote.index, remote.name]);
  return { scope, remotes, controls };
}
