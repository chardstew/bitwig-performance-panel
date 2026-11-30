package com.chxrd.performancepanel;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.Map;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.regex.Pattern;

public final class BridgeServerTest {
    private BridgeServerTest() {}

    public static void main(final String[] args) throws Exception {
        final var commands = new ConcurrentLinkedQueue<Command>();
        final var presetDirectory = Files.createTempDirectory("bpp-section-presets-");
        final var deviceSettings = presetDirectory.resolve("devices.properties");
        try (var server = new BridgeServer(0, () -> "{\"connected\":true}", commands, presetDirectory, deviceSettings)) {
            server.start();
            final String origin = "http://127.0.0.1:" + server.port();
            final HttpClient client = HttpClient.newBuilder()
                .connectTimeout(Duration.ofSeconds(2))
                .build();

            final var state = send(client, HttpRequest.newBuilder(URI.create(origin + "/v1/state")).GET().build());
            require(state.statusCode() == 200, "state status");
            require(state.body().contains("\"connected\":true"), "state body");
            require(server.consumeStateRequest(), "state request signal");

            final var command = send(client, HttpRequest.newBuilder(
                URI.create(origin + "/v1/command?action=set-remote&index=2&value=0.75"))
                .header("Origin", origin)
                .POST(HttpRequest.BodyPublishers.noBody())
                .build());
            require(command.statusCode() == 202, "command status");
            final Command queued = commands.poll();
            require(queued != null && "set-remote".equals(queued.action()), "queued action");
            require(queued.index() == 2 && queued.value() == 0.75, "queued values");

            final URI projectSectionsUri = URI.create(origin + "/v1/command?action=set-project-sections");
            final String projectSections = "session-id\n" + "Mügi".repeat(1300);
            final var sectionCommand = HttpRequest.newBuilder(projectSectionsUri)
                .header("Origin", origin)
                .POST(HttpRequest.BodyPublishers.ofString(projectSections)).build();
            require(send(client, sectionCommand).statusCode() == 202, "project sections body accepted");
            final Command sectionsQueued = commands.poll();
            require(sectionsQueued != null && "set-project-sections".equals(sectionsQueued.action())
                && projectSections.equals(sectionsQueued.text()), "project sections body passed through");
            final var tooLarge = HttpRequest.newBuilder(projectSectionsUri)
                .header("Origin", origin)
                .POST(HttpRequest.BodyPublishers.ofString("x".repeat(256 * 1024 + 1))).build();
            require(send(client, tooLarge).statusCode() == 413 && commands.isEmpty(), "oversized sections body rejected");

            final var foreign = send(client, HttpRequest.newBuilder(
                URI.create(origin + "/v1/command?action=undo"))
                .header("Origin", "https://example.com")
                .POST(HttpRequest.BodyPublishers.noBody())
                .build());
            require(foreign.statusCode() == 403, "foreign origin rejection");

            final String oversized = "x".repeat(4100);
            final var large = send(client, HttpRequest.newBuilder(
                URI.create(origin + "/v1/command?action=undo&text=" + oversized))
                .header("Origin", origin)
                .POST(HttpRequest.BodyPublishers.noBody())
                .build());
            require(large.statusCode() == 413, "oversized query rejection");

            final var asset = send(client, HttpRequest.newBuilder(URI.create(origin + "/")).GET().build());
            require(asset.statusCode() == 200 && asset.body().contains("Performance Panel"), "bundled asset");
            require("nosniff".equals(asset.headers().firstValue("x-content-type-options").orElse("")), "security headers");

            for (final var type : Map.of(
                "/app/fonts/Lato-Regular.ttf", "font/ttf",
                "/app/fonts/Outfit-Latin.woff2", "font/woff2",
                "/app/roids/walnut-veneer.jpg", "image/jpeg").entrySet()) {
                final var file = send(client, HttpRequest.newBuilder(URI.create(origin + type.getKey())).GET().build());
                require(file.statusCode() == 200 && file.headers().firstValue("Content-Type").orElse("").equals(type.getValue()),
                    "bundled asset has correct content type: " + type.getKey());
            }

            final URI sectionList = URI.create(origin + "/v1/section-presets");
            final URI sectionFile = URI.create(sectionList + "/QA.section.json");
            final String section = "{\"kind\":\"section\"}";
            require(send(client, HttpRequest.newBuilder(sectionList).GET().build()).body().isEmpty(), "empty preset directory");
            final var write = HttpRequest.newBuilder(sectionFile)
                .header("Origin", origin).header("Content-Type", "application/json")
                .POST(HttpRequest.BodyPublishers.ofString(section)).build();
            require(send(client, write).statusCode() == 201, "section file created");
            require(send(client, write).statusCode() == 409, "existing section is preserved");
            require(send(client, HttpRequest.newBuilder(sectionList).GET().build()).body().equals("QA.section.json"), "section listed");
            final var savedSection = send(client, HttpRequest.newBuilder(sectionFile).GET().build());
            require(savedSection.body().equals(section), "section file read");
            final String version = savedSection.headers().firstValue("ETag").orElseThrow();
            final var foreignSection = HttpRequest.newBuilder(sectionFile).header("Origin", "https://example.com").GET().build();
            require(send(client, foreignSection).statusCode() == 403, "section file origin rejected");
            final var originlessDelete = HttpRequest.newBuilder(sectionFile).DELETE().build();
            require(send(client, originlessDelete).statusCode() == 403, "section deletion requires the same origin");
            final var foreignDelete = HttpRequest.newBuilder(sectionFile).header("Origin", "https://example.com").DELETE().build();
            require(send(client, foreignDelete).statusCode() == 403, "foreign origin cannot delete a section");
            final var unversionedDelete = HttpRequest.newBuilder(sectionFile).header("Origin", origin).DELETE().build();
            require(send(client, unversionedDelete).statusCode() == 428, "section deletion requires the version shown");
            final var delete = HttpRequest.newBuilder(sectionFile).header("Origin", origin).header("If-Match", version).DELETE().build();
            require(send(client, delete).statusCode() == 200, "section file deleted");
            require(send(client, delete).statusCode() == 404, "deleted section file is absent");
            require(send(client, HttpRequest.newBuilder(sectionList).GET().build()).body().isEmpty(), "deleted section is no longer listed");
            final String replacement = "{\"name\":\"New preset\"}";
            final var replace = HttpRequest.newBuilder(sectionFile).header("Origin", origin).header("Content-Type", "application/json")
                .POST(HttpRequest.BodyPublishers.ofString(replacement)).build();
            require(send(client, replace).statusCode() == 201, "same filename can be saved again");
            require(send(client, delete).statusCode() == 412, "a stale delete cannot remove the replacement");
            require(send(client, HttpRequest.newBuilder(sectionFile).GET().build()).body().equals(replacement), "replacement remains available");
            testDevicePairing(client, origin, commands, deviceSettings);
        } finally {
            Files.deleteIfExists(presetDirectory.resolve("Tablet.section.json"));
            Files.deleteIfExists(deviceSettings);
            Files.deleteIfExists(presetDirectory.resolve("QA.section.json"));
            Files.deleteIfExists(presetDirectory);
        }
    }

    private static void testDevicePairing(final HttpClient client, final String origin,
            final ConcurrentLinkedQueue<Command> commands, final Path deviceSettings) throws Exception {
        final String devices = origin + "/v1/devices";
        require(send(client, HttpRequest.newBuilder(URI.create(devices)).GET().build()).body().contains("\"off\""),
            "device sharing is opt-in");
        require(send(client, post(devices + "?action=start", "https://example.com", "")).statusCode() == 403,
            "foreign site cannot start pairing");

        final var networks = send(client, HttpRequest.newBuilder(URI.create(devices + "?networks=1")).GET().build());
        require(networks.statusCode() == 200, "list pairing networks");
        require(send(client, post(devices + "?action=start&address=127.0.0.1", origin, "")).statusCode() == 409,
            "pairing requires an available private network address");
        if (networks.body().isBlank()) {
            System.out.println("Skipped LAN pairing round trip because no private IPv4 listener is available.");
            return;
        }
        final String selectedAddress = networks.body().split("\\t", 2)[0];
        final var started = send(client, post(devices + "?action=start&address=" + selectedAddress, origin, ""));
        require(started.statusCode() == 200, "start device pairing");
        final var address = Pattern.compile("\"url\":\"([^\"]+)\"").matcher(started.body());
        final var code = Pattern.compile("\"code\":\"([0-9]{6})\"").matcher(started.body());
        require(address.find() && code.find(), "pairing link and code");
        final String deviceOrigin = address.group(1).replaceFirst("/$", "");
        require(selectedAddress.equals(URI.create(deviceOrigin).getHost()), "listener uses selected network address");
        final URI state = URI.create(deviceOrigin + "/v1/state");
        final String pair = deviceOrigin + "/v1/pair?name=iPad";
        require(send(client, HttpRequest.newBuilder(state).GET().build()).statusCode() == 401,
            "unpaired device cannot read state");
        require(send(client, post(pair, "https://example.com", code.group(1))).statusCode() == 403,
            "foreign site cannot pair");
        final var requested = send(client, post(pair, deviceOrigin, code.group(1)));
        require(requested.statusCode() == 202, "valid device requests approval");
        final String cookie = requested.headers().firstValue("Set-Cookie").orElseThrow().split(";", 2)[0];
        final var authenticatedState = HttpRequest.newBuilder(state).header("Cookie", cookie).GET().build();
        final var panelPage = HttpRequest.newBuilder(URI.create(deviceOrigin + "/")).header("Cookie", cookie).GET().build();
        require(send(client, authenticatedState).statusCode() == 401, "pending device waits for approval");
        require(send(client, panelPage).headers().firstValue("Set-Cookie").isEmpty(), "pending cookie is not renewed");
        require(send(client, post(pair, deviceOrigin, code.group(1))).statusCode() == 403, "pairing code is single-use");
        require(send(client, post(devices + "?action=approve", origin, "")).body().contains("\"connected\""),
            "desktop approves device");
        require(send(client, authenticatedState).statusCode() == 200, "paired device reads state");
        final String renewed = send(client, panelPage).headers().firstValue("Set-Cookie").orElseThrow();
        require(renewed.startsWith(cookie + ";") && renewed.contains("Max-Age=31536000"),
            "opening the panel renews the approved cookie for one year");
        final String command = deviceOrigin + "/v1/command?action=";
        require(send(client, post(command + "transport-play", deviceOrigin, "")).statusCode() == 401,
            "paired commands require the approved session");
        require(send(client, postWithCookie(command + "transport-play", "https://example.com", cookie)).statusCode() == 403,
            "paired cookie cannot authorize a foreign origin");
        require(send(client, postWithCookie(command + "unknown-command", deviceOrigin, cookie)).statusCode() == 403,
            "paired device can only use panel commands");
        for (final String action : new String[] {"add-bank", "set-project-sections", "set-panel-skin", "set-show-transport-bar"}) {
            require(send(client, postWithCookie(command + action, deviceOrigin, cookie)).statusCode() == 202,
                "paired panel edit accepted");
            require(action.equals(commands.remove().action()), "paired panel edit queued");
        }
        final URI section = URI.create(deviceOrigin + "/v1/section-presets/Tablet.section.json");
        require(send(client, HttpRequest.newBuilder(section).GET().build()).statusCode() == 401,
            "unpaired device cannot read section files");
        final var saveSection = HttpRequest.newBuilder(section).header("Origin", deviceOrigin)
            .header("Cookie", cookie).header("Content-Type", "application/json")
            .POST(HttpRequest.BodyPublishers.ofString("{\"name\":\"Tablet\"}")).build();
        require(send(client, saveSection).statusCode() == 201, "paired device can save a section file");
        final var readSection = HttpRequest.newBuilder(section).header("Cookie", cookie).GET().build();
        require(send(client, readSection).body().equals("{\"name\":\"Tablet\"}"), "paired device can read the shared section file");
        require(send(client, postWithCookie(command + "transport-play", deviceOrigin, cookie)).statusCode() == 202,
            "paired performance command accepted");
        require("transport-play".equals(commands.remove().action()), "paired command queued");
        final var next = send(client, post(devices + "?action=start", origin, ""));
        final var nextCode = Pattern.compile("\"code\":\"([0-9]{6})\"").matcher(next.body());
        require(nextCode.find(), "second device gets a fresh pairing code");
        require(send(client, authenticatedState).statusCode() == 200, "first device stays connected during pairing");
        final var second = send(client, post(deviceOrigin + "/v1/pair?name=iPhone", deviceOrigin, nextCode.group(1)));
        require(second.statusCode() == 202, "second device requests access");
        final String secondCookie = second.headers().firstValue("Set-Cookie").orElseThrow().split(";", 2)[0];
        final var secondState = HttpRequest.newBuilder(state).header("Cookie", secondCookie).GET().build();
        require(send(client, secondState).statusCode() == 401, "second device needs its own approval");
        final var approved = send(client, post(devices + "?action=approve", origin, ""));
        require(approved.body().contains("iPad") && approved.body().contains("iPhone"), "both devices remembered");
        require(send(client, secondState).statusCode() == 200, "second device reads state");
        final var firstId = Pattern.compile("\"id\":\"([0-9a-f]+)\",\"name\":\"iPad\"").matcher(approved.body());
        require(firstId.find(), "first device has a management ID");
        require(!Files.readString(deviceSettings).contains(secondCookie.substring(secondCookie.indexOf('=') + 1)),
            "stored devices omit raw tokens");

        require(send(client, post(devices + "?action=stop", origin, "")).body().contains("\"off\""),
            "desktop pauses sharing");
        try (var restarted = new BridgeServer(0, () -> "{}", commands, deviceSettings.getParent(), deviceSettings)) {
            restarted.start();
            final String restartOrigin = "http://127.0.0.1:" + restarted.port();
            final String restartDevices = restartOrigin + "/v1/devices";
            final var remembered = send(client, HttpRequest.newBuilder(URI.create(restartDevices)).GET().build());
            require(remembered.body().contains("\"off\"") && remembered.body().contains("iPhone"),
                "pause and remembered devices survive restart");
            require(send(client, post(restartDevices + "?action=resume&address=" + selectedAddress, restartOrigin, ""))
                .body().contains(deviceOrigin), "sharing resumes at the original address");
            require(send(client, authenticatedState).statusCode() == 200, "first saved device reconnects");
            require(send(client, secondState).statusCode() == 200, "second saved device reconnects");
            require(send(client, post(restartDevices + "?action=forget&id=" + firstId.group(1), restartOrigin, ""))
                .statusCode() == 200, "forget first device");
            require(send(client, authenticatedState).statusCode() == 401, "forgotten device loses access");
            require(send(client, panelPage).headers().firstValue("Set-Cookie").isEmpty(), "forgotten cookie is not renewed");
            require(send(client, secondState).statusCode() == 200, "forget leaves second device connected");
        }
        try (var restarted = new BridgeServer(0, () -> "{}", commands, deviceSettings.getParent(), deviceSettings)) {
            restarted.start();
            require(send(client, secondState).statusCode() == 200, "enabled sharing resumes automatically on restart");
            require(send(client, authenticatedState).statusCode() == 401, "revocation survives restart");
        }
    }

    private static HttpRequest post(final String url, final String origin, final String body) {
        return HttpRequest.newBuilder(URI.create(url)).header("Origin", origin)
            .POST(HttpRequest.BodyPublishers.ofString(body)).build();
    }

    private static HttpRequest postWithCookie(final String url, final String origin, final String cookie) {
        return HttpRequest.newBuilder(URI.create(url)).header("Origin", origin).header("Cookie", cookie)
            .POST(HttpRequest.BodyPublishers.noBody()).build();
    }

    private static HttpResponse<String> send(final HttpClient client, final HttpRequest request) throws Exception {
        return client.send(request, HttpResponse.BodyHandlers.ofString());
    }

    private static void require(final boolean condition, final String label) {
        if (!condition) throw new AssertionError(label);
    }
}
