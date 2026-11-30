import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { link, mkdir, mkdtemp, open, readFile, readdir, rm, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const port = Number(process.env.PERFORMANCE_PANEL_APP_PORT || 32147);
const sectionPresets = process.env.PERFORMANCE_PANEL_SECTION_PRESETS_DIR
  || join(homedir(), "Documents", "Bitwig Studio", "Performance Panel", "section-presets");
const maxPresetBytes = 256 * 1024;
const presetRoute = "/v1/section-presets";
let sectionWrite = Promise.resolve();
const types = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".jpg": "image/jpeg",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ttf": "font/ttf",
  ".woff2": "font/woff2"
};

function respond(response, status, body, type = "text/plain; charset=utf-8") {
  response.writeHead(status, {
    "Content-Type": type,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  response.end(body);
}

function isSectionPreset(name) {
  return name.length <= 96 && /^(?!\.)[^\p{Cc}<>:"/\\|?*]+\.section\.json$/iu.test(name);
}

function sectionVersion(contents) {
  return `"${createHash("sha256").update(contents).digest("hex")}"`;
}

function updateSectionFile(action) {
  const result = sectionWrite.then(action);
  sectionWrite = result.catch(() => {});
  return result;
}

async function readSectionFile(file) {
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    if (!(await handle.stat()).isFile()) return null;
    const buffer = Buffer.alloc(maxPresetBytes + 1);
    let size = 0;
    while (size < buffer.length) {
      const { bytesRead } = await handle.read(buffer, size, buffer.length - size);
      if (!bytesRead) break;
      size += bytesRead;
    }
    return buffer.subarray(0, size);
  } finally {
    await handle.close();
  }
}

async function serveSectionPreset(request, response, pathname) {
  const saving = request.method === "POST";
  const deleting = request.method === "DELETE";
  const { host, origin } = request.headers;
  if (!["127.0.0.1:" + port, "localhost:" + port].includes(host)
      || ((saving || deleting || origin) && origin !== "http://" + host)) {
    return respond(response, 403, "Forbidden");
  }
  if (!saving && !deleting && request.method !== "GET") return respond(response, 405, "Method not allowed");
  if (request.method === "GET" && pathname === presetRoute) {
    const entries = await readdir(sectionPresets, { withFileTypes: true }).catch(error => {
      if (error.code === "ENOENT") return [];
      throw error;
    });
    const names = entries.filter(entry => entry.isFile() && isSectionPreset(entry.name)).map(entry => entry.name);
    return respond(response, 200, names.sort().join("\n"));
  }
  const name = pathname.slice(presetRoute.length + 1);
  if (!isSectionPreset(name)) return respond(response, 404, "Preset not found");
  const file = join(sectionPresets, name);
  if (deleting) {
    const status = await updateSectionFile(async () => {
      const contents = await readSectionFile(file);
      if (!contents) return 404;
      if (contents.length > maxPresetBytes) return 413;
      if (!request.headers["if-match"]) return 428;
      if (request.headers["if-match"] !== sectionVersion(contents)) return 412;
      await unlink(file);
      return 200;
    });
    return respond(response, status, "");
  }
  if (!saving) {
    const contents = await readSectionFile(file);
    if (!contents) return respond(response, 404, "Preset not found");
    if (contents.length > maxPresetBytes) return respond(response, 413, "Preset is too large");
    response.setHeader("ETag", sectionVersion(contents));
    return respond(response, 200, contents, types[".json"]);
  }
  if (request.headers["content-type"] !== "application/json") return respond(response, 415, "Expected a JSON preset");
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > maxPresetBytes) return respond(response, 413, "Invalid preset size");
    chunks.push(chunk);
  }
  if (!size) return respond(response, 413, "Invalid preset size");
  await mkdir(sectionPresets, { recursive: true });
  const temporary = await mkdtemp(join(sectionPresets, ".section-"));
  try {
    const pending = join(temporary, "preset.json");
    await writeFile(pending, Buffer.concat(chunks), { mode: 0o600 });
    await updateSectionFile(() => link(pending, file));
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
  respond(response, 201, "");
}

createServer(async (request, response) => {
  try {
    const pathname = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
    if (pathname === presetRoute || pathname.startsWith(presetRoute + "/")) {
      try {
        await serveSectionPreset(request, response, pathname);
      } catch (error) {
        if (error.code === "EEXIST") respond(response, 409, "A section file already uses that name");
        else if (["ENOENT", "ELOOP"].includes(error.code)) respond(response, 404, "Preset not found");
        else respond(response, 500, "Could not access the section preset folder");
      }
      return;
    }
    const requested = pathname === "/" ? "/app/index.html" : pathname;
    const file = resolve(root, "." + requested);
    if (request.method !== "GET" || !file.startsWith(join(root, "app") + sep)) {
      return respond(response, 404, "Not found");
    }
    respond(response, 200, await readFile(file), types[extname(file)] || "application/octet-stream");
  } catch {
    respond(response, 404, "Not found");
  }
}).listen(port, "127.0.0.1", () => {
  process.stdout.write("Performance Panel: http://127.0.0.1:" + port + "\n");
});
