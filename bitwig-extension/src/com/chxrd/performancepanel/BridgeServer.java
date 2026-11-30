package com.chxrd.performancepanel;

import java.io.IOException;
import java.io.InputStream;
import java.net.InetSocketAddress;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.nio.file.FileAlreadyExistsException;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.HashMap;
import java.util.HexFormat;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.Supplier;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;

final class BridgeServer implements AutoCloseable {
    private static final int MAX_QUERY_LENGTH = 4096;
    private static final int MAX_PRESET_BYTES = 256 * 1024;
    private static final String SECTION_PRESETS = "/v1/section-presets";
    private static final Set<String> DEVICE_COMMANDS = Set.of(
        "set-remote", "set-bank-remote", "open-bank", "set-remote-source",
        "previous-track", "next-track", "previous-device", "next-device", "previous-page", "next-page",
        "set-mixer-volume", "set-mixer-pan", "set-mixer-mute", "set-mixer-solo", "set-mixer-arm",
        "add-bank", "release-bank", "set-project-sections", "set-section-order",
        "add-mixer-track", "add-mixer-all", "release-mixer-track",
        "set-include-groups", "set-include-effect-tracks", "set-include-master-track",
        "set-bank-view", "set-use-track-color", "set-show-transport-bar", "set-show-remote-controls",
        "set-remote-controls-position", "set-show-mixer", "set-exclusive-solo",
        "set-mixer-width", "set-mixer-position", "set-panel-title", "set-panel-subtitle", "set-panel-skin",
        "transport-play", "transport-stop", "transport-record", "transport-loop", "transport-metronome",
        "set-tempo", "undo", "redo");
    private final HttpServer server;
    private final Supplier<String> state;
    private final ConcurrentLinkedQueue<Command> commands;
    private final String origin;
    private final Path sectionPresets;
    private final AtomicBoolean stateRequested = new AtomicBoolean(true);
    private final DevicePairing pairing;

    BridgeServer(
        final int port,
        final Supplier<String> state,
        final ConcurrentLinkedQueue<Command> commands) throws IOException {
        this(port, state, commands, Path.of(System.getProperty("user.home"), "Documents",
            "Bitwig Studio", "Performance Panel", "section-presets"),
            Path.of(System.getProperty("user.home"), "Documents", "Bitwig Studio", "Performance Panel", "devices.properties"));
    }

    BridgeServer(
        final int port,
        final Supplier<String> state,
        final ConcurrentLinkedQueue<Command> commands,
        final Path sectionPresets,
        final Path deviceSettings) throws IOException {
        this.state = state;
        this.commands = commands;
        this.sectionPresets = sectionPresets;
        pairing = new DevicePairing(deviceSettings);
        final HttpServer candidate = HttpServer.create(new InetSocketAddress("127.0.0.1", port), 0);
        origin = "http://127.0.0.1:" + candidate.getAddress().getPort();
        try {
            candidate.setExecutor(Executors.newSingleThreadExecutor(runnable -> {
                final Thread thread = new Thread(runnable, "performance-panel-http");
                thread.setDaemon(true);
                return thread;
            }));
            candidate.createContext("/v1/state", this::state);
            candidate.createContext("/v1/command", exchange -> command(exchange, false));
            candidate.createContext("/v1/devices", this::manageDevices);
            candidate.createContext(SECTION_PRESETS, exchange -> sectionPreset(exchange, false));
            candidate.createContext("/health", exchange -> respond(exchange, 200, "text/plain; charset=utf-8", "ok\n"));
            candidate.createContext("/", this::asset);
        } catch (final RuntimeException | Error error) {
            candidate.stop(0);
            throw error;
        }
        server = candidate;
    }

    void start() {
        server.start();
        try {
            pairing.restore(this::pairedDevice);
        } catch (final IOException unavailable) {
            // Devices can select a new connection when the saved address is unavailable.
        }
    }

    int port() { return server.getAddress().getPort(); }

    boolean consumeStateRequest() { return stateRequested.getAndSet(false); }

    private void state(final HttpExchange exchange) throws IOException {
        if (preflight(exchange)) return;
        if (!"GET".equals(exchange.getRequestMethod())) {
            respond(exchange, 405, "application/json", "{\"error\":\"method\"}");
            return;
        }
        stateRequested.set(true);
        respond(exchange, 200, "application/json; charset=utf-8", state.get());
    }

    private void command(final HttpExchange exchange, final boolean paired) throws IOException {
        if (preflight(exchange)) return;
        if (!paired && !trustedOrigin(exchange)) {
            respond(exchange, 403, "application/json", "{\"error\":\"origin\"}");
            return;
        }
        if (!"POST".equals(exchange.getRequestMethod())) {
            respond(exchange, 405, "application/json", "{\"error\":\"method\"}");
            return;
        }
        final String rawQuery = exchange.getRequestURI().getRawQuery();
        if (rawQuery != null && rawQuery.length() > MAX_QUERY_LENGTH) {
            respond(exchange, 413, "application/json", "{\"error\":\"query-too-large\"}");
            return;
        }
        final Map<String, String> query = query(rawQuery);
        final String action = query.getOrDefault("action", "");
        if (action.isBlank()) {
            respond(exchange, 400, "application/json", "{\"error\":\"action\"}");
            return;
        }
        if (paired && !DEVICE_COMMANDS.contains(action)) {
            respond(exchange, 403, "application/json", "{\"error\":\"desktop-only\"}");
            return;
        }
        String text = query.get("text");
        if ("set-project-sections".equals(action)) {
            final byte[] contents = exchange.getRequestBody().readNBytes(MAX_PRESET_BYTES + 1);
            if (contents.length > MAX_PRESET_BYTES) {
                respond(exchange, 413, "application/json", "{\"error\":\"project-sections-too-large\"}");
                return;
            }
            text = new String(contents, StandardCharsets.UTF_8);
        }
        commands.add(Command.of(
            action,
            query.get("bank"),
            query.get("page"),
            query.get("index"),
            query.get("value"),
            text));
        respond(exchange, 202, "application/json", "{\"queued\":true}");
    }

    private void manageDevices(final HttpExchange exchange) throws IOException {
        if (preflight(exchange)) return;
        final String requestOrigin = exchange.getRequestHeaders().getFirst("Origin");
        final String host = exchange.getRequestHeaders().getFirst("Host");
        if (!("127.0.0.1:" + port()).equals(host) || (requestOrigin != null && !trustedOrigin(exchange))) {
            respond(exchange, 403, "text/plain", "Forbidden");
            return;
        }
        final String rawQuery = exchange.getRequestURI().getRawQuery();
        if (rawQuery != null && rawQuery.length() > MAX_QUERY_LENGTH) {
            respond(exchange, 413, "text/plain", "Query too large");
            return;
        }
        final Map<String, String> fields = query(rawQuery);
        if ("GET".equals(exchange.getRequestMethod()) && fields.containsKey("networks")) {
            final StringBuilder available = new StringBuilder();
            for (final var network : DevicePairing.networks(true)) {
                available.append(network.ip()).append('\t')
                    .append(network.label().replaceAll("\\p{Cc}+", " ")).append('\n');
            }
            respond(exchange, 200, "text/plain; charset=utf-8", available.toString());
            return;
        }
        if ("POST".equals(exchange.getRequestMethod()) && requestOrigin != null) {
            try {
                switch (fields.getOrDefault("action", "")) {
                    case "start" -> pairing.start(this::pairedDevice, fields.get("address"));
                    case "resume" -> pairing.resume(this::pairedDevice, fields.get("address"));
                    case "approve" -> pairing.approve();
                    case "cancel" -> pairing.cancel();
                    case "stop" -> pairing.pause();
                    case "forget" -> pairing.forget(fields.get("id"));
                    default -> {
                        respond(exchange, 400, "text/plain", "Unknown pairing action");
                        return;
                    }
                }
            } catch (final IOException error) {
                respond(exchange, 409, "text/plain", error.getMessage());
                return;
            }
        } else if (!"GET".equals(exchange.getRequestMethod())) {
            respond(exchange, 405, "text/plain", "Method not allowed");
            return;
        }
        respond(exchange, 200, "application/json", pairing.status());
    }

    private void pairedDevice(final HttpExchange exchange) throws IOException {
        if (!pairing.accepts(exchange)) {
            respond(exchange, 403, "text/plain", "Device connection unavailable");
            return;
        }
        final String path = exchange.getRequestURI().getPath();
        if ("/v1/pair".equals(path) && "POST".equals(exchange.getRequestMethod())) {
            final String rawQuery = exchange.getRequestURI().getRawQuery();
            if (rawQuery != null && rawQuery.length() > MAX_QUERY_LENGTH) {
                respond(exchange, 413, "text/plain", "Query too large");
                return;
            }
            final String session = pairing.request(exchange, exchange.getRequestBody().readNBytes(9),
                query(rawQuery).get("name"));
            if (session == null) {
                respond(exchange, 403, "text/plain", "Pairing code expired or incorrect");
                return;
            }
            DevicePairing.setCookie(exchange, session);
            respond(exchange, 202, "text/plain", "Waiting for desktop approval");
            return;
        }
        final boolean preset = SECTION_PRESETS.equals(path) || path.startsWith(SECTION_PRESETS + "/");
        if ("/v1/state".equals(path) || "/v1/command".equals(path) || preset) {
            if (!pairing.authorized(exchange)) {
                respond(exchange, 401, "text/plain", "Pair this device first");
            } else if ("/v1/state".equals(path)) {
                state(exchange);
            } else if (preset) {
                sectionPreset(exchange, true);
            } else {
                command(exchange, true);
            }
            return;
        }
        if ("GET".equals(exchange.getRequestMethod()) && ("/".equals(path) || "/app/index.html".equals(path))) {
            pairing.renewCookie(exchange);
        }
        asset(exchange);
    }

    private void asset(final HttpExchange exchange) throws IOException {
        if (!"GET".equals(exchange.getRequestMethod())) {
            respond(exchange, 405, "text/plain; charset=utf-8", "Method not allowed\n");
            return;
        }
        final String requested = exchange.getRequestURI().getPath();
        final String resource = "/".equals(requested) ? "/app/index.html" : requested;
        if (!resource.startsWith("/app/") || resource.contains("..")) {
            respond(exchange, 404, "text/plain; charset=utf-8", "Not found\n");
            return;
        }
        try (InputStream input = BridgeServer.class.getResourceAsStream(resource)) {
            if (input == null) {
                respond(exchange, 404, "text/plain; charset=utf-8", "Not found\n");
                return;
            }
            respond(exchange, 200, contentType(resource), input.readAllBytes());
        }
    }

    private void sectionPreset(final HttpExchange exchange, final boolean paired) throws IOException {
        final String host = exchange.getRequestHeaders().getFirst("Host");
        final String requestOrigin = exchange.getRequestHeaders().getFirst("Origin");
        final String method = exchange.getRequestMethod();
        final boolean saving = "POST".equals(method);
        final boolean deleting = "DELETE".equals(method);
        if ((!paired && !(("127.0.0.1:" + port()).equals(host) || ("localhost:" + port()).equals(host)))
            || ((saving || deleting || requestOrigin != null) && !("http://" + host).equals(requestOrigin))) {
            respond(exchange, 403, "text/plain", "Forbidden");
            return;
        }
        final String path = exchange.getRequestURI().getPath();
        final String name = path.startsWith(SECTION_PRESETS + "/") ? path.substring(SECTION_PRESETS.length() + 1) : "";
        try {
            if (!saving && !deleting && !"GET".equals(method)) {
                respond(exchange, 405, "text/plain", "Method not allowed");
            } else if ("GET".equals(method) && SECTION_PRESETS.equals(path)) {
                if (!Files.isDirectory(sectionPresets)) {
                    respond(exchange, 200, "text/plain; charset=utf-8", "");
                    return;
                }
                final String names;
                try (var files = Files.list(sectionPresets)) {
                    names = String.join("\n", files.filter(file -> sectionPresetName(file.getFileName().toString()))
                        .filter(file -> Files.isRegularFile(file, LinkOption.NOFOLLOW_LINKS))
                        .map(file -> file.getFileName().toString()).sorted().toList());
                }
                respond(exchange, 200, "text/plain; charset=utf-8", names);
            } else if (!sectionPresetName(name)) {
                respond(exchange, 404, "text/plain", "Preset not found");
            } else if (saving) {
                if (!"application/json".equals(exchange.getRequestHeaders().getFirst("Content-Type"))) {
                    respond(exchange, 415, "text/plain", "Expected a JSON preset");
                    return;
                }
                final byte[] contents = exchange.getRequestBody().readNBytes(MAX_PRESET_BYTES + 1);
                if (contents.length == 0 || contents.length > MAX_PRESET_BYTES) {
                    respond(exchange, 413, "text/plain", "Invalid preset size");
                    return;
                }
                Files.createDirectories(sectionPresets);
                final Path temporary = Files.createTempFile(sectionPresets, ".section-", ".tmp");
                try {
                    Files.write(temporary, contents);
                    synchronized (sectionPresets) {
                        Files.createLink(sectionPresets.resolve(name), temporary);
                    }
                } finally {
                    Files.deleteIfExists(temporary);
                }
                respond(exchange, 201, "text/plain", "");
            } else {
                readOrDeleteSection(exchange, sectionPresets.resolve(name), deleting);
            }
        } catch (final FileAlreadyExistsException error) {
            respond(exchange, 409, "text/plain", "A section file already uses that name");
        } catch (final IOException | UnsupportedOperationException error) {
            respond(exchange, 500, "text/plain", "Could not access the section preset folder");
        }
    }

    private void readOrDeleteSection(final HttpExchange exchange, final Path file, final boolean deleting) throws IOException {
        final byte[] contents;
        final String version;
        final int status;
        synchronized (sectionPresets) {
            if (!Files.isRegularFile(file, LinkOption.NOFOLLOW_LINKS)) {
                respond(exchange, 404, "text/plain", "Preset not found");
                return;
            }
            try (InputStream input = Files.newInputStream(file, LinkOption.NOFOLLOW_LINKS)) {
                contents = input.readNBytes(MAX_PRESET_BYTES + 1);
            }
            if (contents.length > MAX_PRESET_BYTES) {
                respond(exchange, 413, "text/plain", "Preset is too large");
                return;
            }
            version = sectionVersion(contents);
            final String expected = exchange.getRequestHeaders().getFirst("If-Match");
            if (!deleting) status = 200;
            else if (expected == null) status = 428;
            else if (!version.equals(expected)) status = 412;
            else status = Files.deleteIfExists(file) ? 200 : 404;
        }
        if (deleting) respond(exchange, status, "text/plain", "");
        else {
            exchange.getResponseHeaders().set("ETag", version);
            respond(exchange, 200, "application/json; charset=utf-8", contents);
        }
    }

    private static String sectionVersion(final byte[] contents) {
        try {
            return "\"" + HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(contents)) + "\"";
        } catch (final NoSuchAlgorithmException impossible) {
            throw new IllegalStateException(impossible);
        }
    }

    private static boolean sectionPresetName(final String name) {
        return name.length() <= 96 && name.matches("(?i)(?!\\.)[^\\p{Cc}<>:\"/\\\\|?*]+\\.section\\.json");
    }

    private static String contentType(final String path) {
        if (path.endsWith(".html")) return "text/html; charset=utf-8";
        if (path.endsWith(".css")) return "text/css; charset=utf-8";
        if (path.endsWith(".js") || path.endsWith(".mjs")) return "text/javascript; charset=utf-8";
        if (path.endsWith(".json")) return "application/json; charset=utf-8";
        if (path.endsWith(".svg")) return "image/svg+xml";
        if (path.endsWith(".png")) return "image/png";
        if (path.endsWith(".jpg")) return "image/jpeg";
        if (path.endsWith(".ttf")) return "font/ttf";
        if (path.endsWith(".woff2")) return "font/woff2";
        return "application/octet-stream";
    }

    private static boolean preflight(final HttpExchange exchange) throws IOException {
        if (!"OPTIONS".equals(exchange.getRequestMethod())) return false;
        cors(exchange);
        exchange.sendResponseHeaders(204, -1);
        exchange.close();
        return true;
    }

    private boolean trustedOrigin(final HttpExchange exchange) {
        final String requestOrigin = exchange.getRequestHeaders().getFirst("Origin");
        return requestOrigin == null
            || origin.equals(requestOrigin)
            || "http://127.0.0.1:32147".equals(requestOrigin);
    }

    private static Map<String, String> query(final String raw) {
        final Map<String, String> values = new HashMap<>();
        if (raw == null || raw.isBlank()) return values;
        for (final String pair : raw.split("&")) {
            final String[] parts = pair.split("=", 2);
            final String key = URLDecoder.decode(parts[0], StandardCharsets.UTF_8);
            final String value = parts.length == 2
                ? URLDecoder.decode(parts[1], StandardCharsets.UTF_8)
                : "";
            values.put(key, value);
        }
        return values;
    }

    private static void respond(
        final HttpExchange exchange,
        final int status,
        final String contentType,
        final String body) throws IOException {
        final byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
        respond(exchange, status, contentType, bytes);
    }

    private static void respond(
        final HttpExchange exchange,
        final int status,
        final String contentType,
        final byte[] bytes) throws IOException {
        cors(exchange);
        exchange.getResponseHeaders().set("Content-Type", contentType);
        exchange.getResponseHeaders().set("Cache-Control", "no-store");
        exchange.getResponseHeaders().set("Content-Security-Policy", "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self'; connect-src 'self' http://127.0.0.1:32146");
        exchange.getResponseHeaders().set("Referrer-Policy", "no-referrer");
        exchange.getResponseHeaders().set("X-Content-Type-Options", "nosniff");
        exchange.getResponseHeaders().set("X-Frame-Options", "SAMEORIGIN");
        exchange.sendResponseHeaders(status, bytes.length);
        exchange.getResponseBody().write(bytes);
        exchange.close();
    }

    private static void cors(final HttpExchange exchange) {
        final String origin = exchange.getRequestHeaders().getFirst("Origin");
        if ("http://127.0.0.1:32147".equals(origin)) {
            exchange.getResponseHeaders().set("Access-Control-Allow-Origin", origin);
        }
        exchange.getResponseHeaders().set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
        exchange.getResponseHeaders().set("Access-Control-Allow-Headers", "Content-Type");
    }

    @Override
    public void close() {
        pairing.close();
        server.stop(0);
    }
}
