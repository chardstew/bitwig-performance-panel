import { touchTuning, saveTouchTuning } from "./touch-menu.mjs";

const MAX_EVENTS = 320;
const MAX_RECORDINGS = 10;
const MAX_DURATION = 90_000;
const CONTROL_SELECTOR = ".remote:not(.empty), .control, .mixer-channel";
const EVENT_TYPES = ["pointerdown", "pointermove", "pointerup", "pointercancel", "lostpointercapture", "contextmenu", "click"];
const notes = new Set(["Browser overlay", "Control stopped moving"]);
const pending = [];
let lastSubmitted;

export function openTouchTest(build) {
  const existing = document.querySelector(".touch-test [data-action=close]");
  if (existing) {
    existing.focus({ preventScroll: true });
    return;
  }
  const panel = document.createElement("aside");
  panel.className = "touch-test";
  panel.setAttribute("aria-label", "Calibrate touch");
  panel.innerHTML = `
    <header class="hotkey-header">
      <strong>Calibrate touch</strong>
      <button type="button" data-action="close" aria-label="Close touch calibration">×</button>
    </header>
    <p role="status">Adjust touch response. Record any issue that persists.</p>
    <label>Drag speed <output data-speed-value></output><input type="range" data-speed aria-label="Drag speed" min="50" max="200" step="5"></label>
    <label>Drag tolerance <output data-tolerance-value></output><input type="range" data-tolerance aria-label="Drag tolerance" aria-describedby="touch-tolerance-help" min="0" max="12" step="1"></label>
    <p class="touch-test-help" id="touch-tolerance-help">Speed and tolerance apply to finger drags. Tolerance sets how far a drag must move to start.</p>
    <div>
      <button type="button" data-action="save">Apply to Performance Panel</button>
      <button type="button" data-action="reset">Restore defaults</button>
    </div>
    <form class="touch-recording-actions" action="https://chardstew.com/bppcalibrate/" method="post" target="_blank" rel="noopener">
      <input type="hidden" name="form-name" value="bpp-touch-test">
      <input type="hidden" name="report">
      <button type="button" data-action="start">Start recording</button>
      <button type="button" data-action="stop" disabled>Stop</button>
      <button type="button" data-action="review" disabled>Review</button>
      <button type="submit" data-action="send" disabled>Send report</button>
    </form>
    <p class="touch-recording-count" aria-live="polite"></p>
    <fieldset data-markers disabled>
      <legend>Optional · mark only what you see</legend>
      <button type="button" data-mark="Browser overlay">Saw browser overlay</button>
      <button type="button" data-mark="Control stopped moving">Control stopped moving</button>
    </fieldset>
    <dialog class="hotkey-dialog touch-report-dialog" aria-labelledby="touch-report-title">
      <header class="hotkey-header">
        <h2 id="touch-report-title">Review report</h2>
        <form method="dialog"><button aria-label="Close report">×</button></form>
      </header>
      <pre></pre>
      <button type="button" data-action="download">Download report</button>
    </dialog>`;
  document.body.append(panel);

  const status = panel.querySelector("[role=status]");
  const buttons = Object.fromEntries([...panel.querySelectorAll("[data-action]")].map(button => [button.dataset.action, button]));
  const speed = panel.querySelector("[data-speed]");
  const tolerance = panel.querySelector("[data-tolerance]");
  const preview = panel.querySelector(".touch-report-dialog");
  const sendForm = panel.querySelector(".touch-recording-actions");
  const count = panel.querySelector(".touch-recording-count");
  function showTuning({ speed: dragSpeed, tolerance: dragTolerance } = touchTuning()) {
    speed.value = dragSpeed;
    tolerance.value = dragTolerance;
    panel.querySelector("[data-speed-value]").value = dragSpeed === 100 ? "100% · standard" : `${dragSpeed}% · ${dragSpeed < 100 ? "slower" : "faster"}`;
    panel.querySelector("[data-tolerance-value]").value = dragTolerance === 4 ? "Standard" : `${dragTolerance} px`;
  }
  const draft = () => ({ speed: speed.valueAsNumber, tolerance: tolerance.valueAsNumber });
  showTuning();
  speed.addEventListener("input", () => showTuning(draft()));
  tolerance.addEventListener("input", () => showTuning(draft()));
  const markers = panel.querySelector("[data-markers]");
  const listeners = new Map();
  let recording;

  function reportFor(recordings) {
    return { schema: 2, source: "live-bpp", recordings };
  }

  function reviewableReport() {
    return pending.length ? reportFor(pending) : lastSubmitted;
  }

  function updateActions() {
    buttons.start.disabled = Boolean(recording) || pending.length >= MAX_RECORDINGS;
    buttons.stop.disabled = markers.disabled = !recording;
    buttons.review.disabled = Boolean(recording) || !reviewableReport();
    buttons.send.disabled = Boolean(recording) || !pending.length;
    count.textContent = `${pending.length} of ${MAX_RECORDINGS} recordings ready`;
  }

  updateActions();

  function add(kind, data = {}) {
    if (!recording) return;
    recording.events.push({ ms: Math.round(performance.now() - recording.start), kind, ...data });
    if (recording.events.length >= MAX_EVENTS) stop("Event limit reached.");
  }

  function observe(doc) {
    if (listeners.has(doc)) return;
    const surface = doc === document ? "panel" : "faceplate";
    const gestures = new Map();
    const abort = new AbortController();
    const options = { passive: true, signal: abort.signal };
    listeners.set(doc, abort);
    for (const kind of EVENT_TYPES) {
      doc.addEventListener(kind, observeGesture, { ...options, capture: kind !== "pointermove" });
    }
    doc.addEventListener("touchstart", event => {
      if (!onPanel(event)) return;
      add("touchstart", { surface, controlHit: Boolean(event.target.closest?.(CONTROL_SELECTOR)) });
    }, { ...options, capture: true });
    doc.addEventListener("bpp-touch-menu-suppressed", () => {
      add("style-menu-suppressed", { surface: "faceplate" });
    }, options);
    doc.addEventListener("load", event => {
      if (event.target.matches?.("iframe.roids-faceplate")) watchFrame(event.target);
    }, { ...options, capture: true });

    function onPanel(event) {
      return doc !== document || Boolean(event.target.closest?.("#panel-scroll, .panel-scroll"));
    }

    function observeGesture(event) {
      const gesture = gestures.get(event.pointerId);
      const now = performance.now();
      if (event.type === "pointermove" && (!gesture?.range || now - gesture.last < 80)) return;
      const control = gesture?.control ?? event.target.closest?.(CONTROL_SELECTOR);
      if (!control) {
        if (event.type === "pointerdown" && onPanel(event)) {
          add("pointerdown", { surface, input: event.pointerType || "unknown", controlHit: false });
        }
        return;
      }

      const button = event.target.closest?.("button");
      const kind = gesture?.kind ?? (button?.closest(".switch-bank[data-keypad]") ? "keypad" : button ? "button" : "drag");
      let range = gesture?.range;
      if (event.type === "pointerdown" && event.button === 0) {
        if (!button) range = control.querySelector('input[type="range"]');
        gestures.set(event.pointerId, { control, kind, range, last: now, value: range?.value });
      }
      const value = range?.value;
      const changed = gesture?.value !== undefined && value !== gesture.value;
      if (gesture) {
        gesture.last = now;
        gesture.value = value;
      }
      add(event.type, {
        input: ["mouse", "pen", "touch"].includes(event.pointerType) ? event.pointerType : "unknown",
        fromTouch: event.sourceCapabilities?.firesTouchEvents === true,
        button: event.button,
        control: kind,
        changed,
        edge: value === "0" || value === "1",
        surface,
      });
      if (["pointerup", "pointercancel", "lostpointercapture"].includes(event.type)) gestures.delete(event.pointerId);
    }
  }

  function watchFrame(frame) {
    // Reloaded and removed frames should release their listeners during long tests.
    for (const [doc, abort] of listeners) {
      if (doc === document || [...document.querySelectorAll("iframe.roids-faceplate")].some(item => item.contentDocument === doc)) continue;
      abort.abort();
      listeners.delete(doc);
    }
    if (frame.contentDocument) observe(frame.contentDocument);
  }

  function start() {
    if (buttons.start.disabled) return;
    const dialog = document.getElementById("control-style");
    const menu = new MutationObserver(() => {
      if (dialog.open) add("style-menu-open");
    });
    menu.observe(dialog, { attributes: true, attributeFilter: ["open"] });
    recording = { start: performance.now(), events: [], menu, timer: setTimeout(() => stop("Time limit reached."), MAX_DURATION) };
    observe(document);
    for (const frame of document.querySelectorAll("iframe.roids-faceplate")) watchFrame(frame);
    const abort = listeners.get(document);
    document.addEventListener("fullscreenchange", () => add("page-fullscreen-change", { active: Boolean(document.fullscreenElement) }), { signal: abort.signal });
    add("tuning", touchTuning());
    updateActions();
    status.textContent = "Recreate the issue on your macros, then press Stop.";
  }

  function stop(reason = "Recording stopped.", keepEmpty = false) {
    if (!recording) return;
    clearTimeout(recording.timer);
    recording.menu.disconnect();
    const observedFaceplates = listeners.size - 1;
    for (const abort of listeners.values()) abort.abort();
    listeners.clear();
    const { events, start } = recording;
    recording = undefined;
    const capturedInput = events.some(event => event.surface);
    if (capturedInput || keepEmpty) {
      pending.push({ build: build(), durationMs: Math.round(performance.now() - start), observedFaceplates, capturedInput, events });
      status.textContent = pending.length === MAX_RECORDINGS
        ? "Batch full. Review or send it to continue."
        : capturedInput ? `${reason} Record again, review, or send.`
          : "No input detected. You can still send this recording.";
    } else {
      status.textContent = "No input captured.";
    }
    updateActions();
  }

  function apply(tuning) {
    if (!saveTouchTuning(tuning)) {
      status.textContent = "Couldn’t save touch settings in this browser.";
      return;
    }
    showTuning(tuning);
    add("tuning", tuning);
    status.textContent = "Touch settings applied in this browser.";
  }
  buttons.save.addEventListener("click", () => apply(draft()));
  buttons.reset.addEventListener("click", () => apply({ speed: 100, tolerance: 4 }));
  buttons.start.addEventListener("click", start);
  buttons.stop.addEventListener("click", () => stop(undefined, true));
  const dismiss = new AbortController();
  function close() {
    stop();
    dismiss.abort();
    panel.remove();
    document.getElementById("settings-toggle").focus({ preventScroll: true });
  }
  buttons.close.addEventListener("click", close);
  document.addEventListener("keydown", event => {
    if (event.key !== "Escape" || document.querySelector("dialog[open]")) return;
    event.preventDefault();
    event.stopPropagation();
    close();
  }, { capture: true, signal: dismiss.signal });
  buttons.close.focus({ preventScroll: true });
  buttons.review.addEventListener("click", () => {
    const report = reviewableReport();
    if (!report) return;
    preview.querySelector("h2").textContent = pending.length ? "Review report" : "Last submitted report";
    preview.querySelector("pre").textContent = JSON.stringify(report, null, 2);
    preview.showModal();
  });
  sendForm.addEventListener("submit", event => {
    if (buttons.send.disabled || event.defaultPrevented) {
      event.preventDefault();
      return;
    }
    lastSubmitted = reportFor(pending.splice(0));
    sendForm.elements.namedItem("report").value = JSON.stringify(lastSubmitted);
    updateActions();
    status.textContent = "Check the new tab for confirmation. You can record again here.";
  });
  markers.addEventListener("click", event => {
    if (notes.has(event.target.dataset.mark)) add("observed", { symptom: event.target.dataset.mark });
  });
  buttons.download.addEventListener("click", () => {
    const report = reviewableReport();
    if (!report) return;
    const url = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "bpp-touch-report.json";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
}
