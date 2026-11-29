const localHost = ["127.0.0.1", "localhost"].includes(location.hostname);
export const pairedClient = !localHost;
export const bridgeOrigin = localHost && location.port !== "32146" ? "http://127.0.0.1:32146" : location.origin;

const byId = id => document.getElementById(id);
let requestInvite;

export function setDeviceConnection(connection) {
  if (!pairedClient) return;
  const entry = byId("device-entry");
  const previous = entry.dataset.connection;
  if (connection === previous) return;
  if (connection === "unavailable" && (entry.hidden || previous === "approval")) return;
  if (connection === "pairing" && previous === "approval") return;
  if (connection === "connected") requestInvite = undefined;
  entry.dataset.connection = connection;
  entry.hidden = connection === "connected";
  byId("device-entry-form").hidden = connection !== "pairing";
  byId("device-entry-status").textContent = {
    checking: "Connecting to Performance Panel…",
    unavailable: "Waiting for the Bitwig computer. Check that sharing is on and this device is using the same network.",
    pairing: "Open BPP in a paired browser, or scan a fresh QR code to pair this one.",
    approval: "Approve this device on the Bitwig computer.",
    connected: "",
  }[connection];
  if (connection === "pairing" && requestInvite) {
    const request = requestInvite;
    requestInvite = undefined;
    void request();
  }
}

export function setupPairing() {
  if (pairedClient) {
    setupDeviceEntry();
  } else {
    setupDesktopPairing();
  }
}

function setupDesktopPairing() {
  const dialog = byId("pair-device");
  const status = byId("pair-device-status");
  const action = byId("pair-device-action");
  const stop = byId("pair-device-stop");
  const resume = byId("pair-device-resume");
  const list = byId("pair-device-list");
  const copy = byId("pair-device-copy");
  const link = byId("pair-device-link");
  const linkRow = byId("pair-device-link-row");
  const codeField = byId("pair-device-code");
  const codeRow = byId("pair-device-code-row");
  const network = byId("pair-device-network");
  const qr = byId("pair-device-qr");
  const manual = byId("pair-device-manual");
  let timer;
  let busy = false;
  let phase;
  let next = "start";
  let requestId = 0;
  let preferredAddress;
  let networksLoaded = false;
  let deviceList;
  let knownDevices = new Set();
  let backdropPointer;
  let qrLink;

  function updateButtons() {
    action.disabled = busy || !phase || (next === "start" && phase === "off" && !network.value);
    stop.disabled = busy;
    resume.disabled = busy || !network.value;
    network.disabled = busy || !network.value;
    for (const button of list.querySelectorAll("button")) {
      button.disabled = busy || phase === "waiting" || phase === "requested";
    }
  }

  async function loadNetworks() {
    try {
      const response = await fetch(`${bridgeOrigin}/v1/devices?networks=1`, {
        cache: "no-store", signal: AbortSignal.timeout(1500),
      });
      if (!response.ok) return;
      const chosen = network.value || preferredAddress;
      networksLoaded = true;
      const connections = (await response.text()).trim().split("\n").filter(Boolean)
        .map(line => line.split("\t"));
      const options = connections.map(([address, name = "Network"]) => new Option(
        connections.filter(([, label]) => label === name).length > 1 ? `${name} · ${address}` : name,
        address,
      ));
      network.replaceChildren(...(options.length ? options : [new Option("No local connection available", "")]));
      if (options.some(option => option.value === chosen)) network.value = chosen;
    } finally {
      updateButtons();
    }
  }

  async function showQR(value) {
    try {
      const { encode } = await import("../vendor/uqr.mjs");
      if (!dialog.open || qrLink !== value) return;
      const { data, size } = encode(value, { border: 4 });
      qr.width = qr.height = size * 5;
      const context = qr.getContext("2d");
      context.fillStyle = "#fff";
      context.fillRect(0, 0, qr.width, qr.height);
      context.fillStyle = "#000";
      data.forEach((row, y) => row.forEach((dark, x) => {
        if (dark) context.fillRect(x * 5, y * 5, 5, 5);
      }));
      qr.hidden = false;
    } catch {
      if (dialog.open && qrLink === value) status.textContent = "Copy the link to your device or enter it manually.";
    }
  }

  function setQR(value, label) {
    if (qrLink === value) return;
    qrLink = value;
    qr.hidden = true;
    if (value) {
      qr.setAttribute("aria-label", label);
      void showQR(value);
    }
  }

  function show(device) {
    const { status: currentPhase, url, code, devices } = device;
    preferredAddress = device.address;
    phase = currentPhase;
    next = phase === "requested" ? "approve" : "start";
    action.textContent = phase === "requested" ? "Approve Device" : "Add Device";
    action.hidden = phase === "waiting";
    byId("pair-device-network-row").hidden = phase !== "off";
    stop.hidden = phase === "off";
    stop.textContent = phase === "connected" ? "Pause Sharing" : "Cancel Pairing";
    resume.hidden = phase !== "off" || !devices.length;
    list.hidden = !devices.length;
    const signature = JSON.stringify(devices);
    if (signature !== deviceList) {
      deviceList = signature;
      list.replaceChildren(...devices.map(saved => {
        const row = document.createElement("li");
        row.toggleAttribute("data-online", saved.online === true);
        const label = document.createElement("span");
        label.textContent = `${saved.name} · ${saved.online ? "Connected" : "Offline"}`;
        const forget = document.createElement("button");
        forget.type = "button";
        forget.textContent = "Forget";
        forget.setAttribute("aria-label", `Forget ${saved.name}`);
        forget.addEventListener("click", () => void update("forget", saved.id));
        row.append(label, forget);
        return row;
      }));
    }
    const codeAvailable = phase === "waiting" && Boolean(url && code);
    linkRow.hidden = !url;
    copy.hidden = !codeAvailable;
    manual.hidden = codeRow.hidden = !codeAvailable;
    const visibleCode = codeAvailable ? code : "";
    if (codeField.value !== visibleCode) codeField.value = visibleCode;
    if (link.value !== (url || "")) link.value = url || "";
    const panelLink = phase === "connected" && Boolean(url);
    if (codeAvailable) setQR(`${url}#pair=${code}`, "Pairing QR code");
    else setQR(panelLink ? url : undefined, "Panel link QR code");
    const message = {
      off: devices.length ? "Device sharing is paused." : "Choose the connection your device will use.",
      waiting: "Scan with your device’s camera, then approve here.",
      requested: `Approve the request from ${device.device}.`,
      connected: "Scan to reconnect, or reopen the panel in your paired browser or Home Screen app.",
    }[phase];
    if (status.textContent !== message) status.textContent = message;
  }

  async function update(operation, deviceId) {
    if (busy) return;
    clearTimeout(timer);
    const id = ++requestId;
    busy = Boolean(operation);
    if (busy) updateButtons();
    try {
      const query = operation ? new URLSearchParams({ action: operation }) : null;
      if (phase === "off" && (operation === "start" || operation === "resume")) query.set("address", network.value);
      if (deviceId) query.set("id", deviceId);
      const response = await fetch(`${bridgeOrigin}/v1/devices${query ? `?${query}` : ""}`, {
        method: operation ? "POST" : "GET",
        cache: "no-store",
        signal: AbortSignal.timeout(1500),
      });
      if (response.status === 404) throw new Error("Restart Bitwig to load the updated pairing controller.");
      if (!response.ok) throw new Error(response.status === 409 ? await response.text() : "Could not reach device pairing. Check that Bitwig is running the updated controller.");
      const device = await response.json();
      if (id === requestId && dialog.open) {
        if (!Array.isArray(device.devices)) {
          phase = undefined;
          action.hidden = stop.hidden = resume.hidden = true;
          byId("pair-device-network-row").hidden = true;
          throw new Error("Restart Bitwig to load saved device pairing.");
        }
        const joined = (phase === "waiting" || phase === "requested") &&
          device.devices.some(saved => !knownDevices.has(saved.id));
        knownDevices = new Set(device.devices.map(saved => saved.id));
        if (operation === "approve" || joined) {
          if (dialog.open) dialog.close();
          return;
        }
        show(device);
        if (dialog.open && !networksLoaded) void loadNetworks().catch(() => {});
      }
    } catch (error) {
      if (id === requestId) status.textContent = error.message;
    } finally {
      if (id === requestId) {
        busy = false;
        updateButtons();
        if (dialog.open && phase && phase !== "off") timer = setTimeout(update, 1000);
      }
    }
  }

  byId("pair-device-open").addEventListener("click", () => {
    byId("settings-menu").hidden = true;
    byId("settings-toggle").setAttribute("aria-expanded", "false");
    networksLoaded = false;
    phase = undefined;
    knownDevices.clear();
    updateButtons();
    network.replaceChildren();
    dialog.showModal();
    void update();
  });
  action.addEventListener("click", () => void update(next));
  stop.addEventListener("click", () => void update(phase === "connected" ? "stop" : "cancel"));
  resume.addEventListener("click", () => void update("resume"));
  network.addEventListener("change", updateButtons);
  async function copyField(field) {
    if (!field.value) return;
    try { await navigator.clipboard.writeText(field.value); }
    catch {
      field.focus();
      field.select();
    }
  }
  copy.addEventListener("click", () => void copyField(link));
  byId("pair-device-copy-code").addEventListener("click", () => void copyField(codeField));
  function isBackdrop(event) {
    if (event.target !== dialog) return false;
    const bounds = dialog.getBoundingClientRect();
    return event.clientX < bounds.left || event.clientX > bounds.right ||
      event.clientY < bounds.top || event.clientY > bounds.bottom;
  }
  dialog.addEventListener("pointerdown", event => {
    backdropPointer = event.button === 0 && isBackdrop(event) ? event.pointerId : undefined;
  });
  dialog.addEventListener("pointerup", event => {
    if (backdropPointer === event.pointerId && isBackdrop(event)) dialog.close();
    backdropPointer = undefined;
  });
  dialog.addEventListener("close", () => {
    clearTimeout(timer);
    backdropPointer = undefined;
    manual.hidden = linkRow.hidden = codeRow.hidden = true;
    setQR(undefined);
    link.value = codeField.value = "";
    byId("settings-toggle").focus({ preventScroll: true });
  });
}

function setupDeviceEntry() {
  const form = byId("device-entry-form");
  const field = byId("device-entry-code");
  const status = byId("device-entry-status");
  const code = new URLSearchParams(location.hash.slice(1)).get("pair");
  document.documentElement.dataset.pairedClient = "";
  setDeviceConnection("checking");

  async function request() {
    if (!form.reportValidity()) return;
    const button = form.querySelector("button");
    button.disabled = true;
    form.hidden = true;
    status.textContent = "Requesting access…";
    try {
      const platform = /iPhone|iPod/.test(navigator.userAgent) ? "iPhone"
        : /iPad/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1) ? "iPad"
        : /Android/.test(navigator.userAgent) ? "Android" : "Browser";
      const deviceName = navigator.standalone || matchMedia("(display-mode: standalone)").matches
        ? `${platform} Home Screen` : platform;
      const response = await fetch(`/v1/pair?name=${encodeURIComponent(deviceName)}`, {
        method: "POST", body: field.value, signal: AbortSignal.timeout(3000),
      });
      if (!response.ok) throw new Error("Could not request access. Check the code or restart pairing on the desktop.");
      setDeviceConnection("approval");
    } catch (error) {
      form.hidden = false;
      status.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  }

  form.addEventListener("submit", event => {
    event.preventDefault();
    void request();
  });
  if (code) {
    history.replaceState(null, "", location.pathname + location.search);
    field.value = code;
    if (/^(?:[0-9]{6}|[0-9]{8})$/.test(code)) requestInvite = request;
  }
}
