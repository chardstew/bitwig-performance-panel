const storageKey = "performance-panel-touch-tuning";
const defaults = { speed: 100, tolerance: 4 };
let tuning;

function normalize({ speed, tolerance } = {}) {
  return {
    speed: Number.isFinite(speed) ? Math.min(200, Math.max(50, speed)) : defaults.speed,
    tolerance: Number.isFinite(tolerance) ? Math.min(12, Math.max(0, tolerance)) : defaults.tolerance,
  };
}

export function touchTuning() {
  if (!tuning) {
    try { tuning = normalize(JSON.parse(localStorage.getItem(storageKey)) ?? {}); }
    catch { tuning = defaults; }
  }
  return tuning;
}

export function saveTouchTuning(value) {
  const next = normalize(value);
  try {
    localStorage.setItem(storageKey, JSON.stringify(next));
    window.dispatchEvent(new Event("bpp-touch-tuning"));
    return true;
  } catch {
    return false;
  }
}

if (typeof window !== "undefined") {
  window.addEventListener("storage", event => {
    if (event.key === storageKey || event.key === null) tuning = undefined;
  });
  window.addEventListener("bpp-touch-tuning", () => { tuning = undefined; });
}

export function isTouchContextMenu(event) {
  return event.pointerType === "touch" || event.sourceCapabilities?.firesTouchEvents === true;
}

export function suppressDragMenu(event, touchDrag, touchLiftedAt) {
  if (!isTouchContextMenu(event)) return false;
  return touchDrag || (touchLiftedAt !== undefined && event.timeStamp >= touchLiftedAt && event.timeStamp - touchLiftedAt <= 400);
}
