package com.chxrd.performancepanel;

import java.io.IOException;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.InterfaceAddress;
import java.net.NetworkInterface;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.time.Duration;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Properties;
import java.util.StringJoiner;
import java.util.concurrent.TimeUnit;
import java.util.regex.Pattern;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpHandler;
import com.sun.net.httpserver.HttpServer;

final class DevicePairing implements AutoCloseable {
    private static final SecureRandom RANDOM = new SecureRandom();
    private static final long PAIRING_WINDOW = Duration.ofMinutes(5).toNanos();
    private static final long ONLINE_WINDOW = Duration.ofSeconds(8).toNanos();
    private static final int LAN_PORT = 32149;
    private static final int MAX_DEVICES = 16;
    private static final String COOKIE = "bpp_device";
    private static final long COOKIE_MAX_AGE = Duration.ofDays(365).toSeconds();

    private final Path settings;
    private final Map<String, Device> devices = new LinkedHashMap<>();
    private HttpServer listener;
    private InterfaceAddress network;
    private String preferredAddress;
    private String code;
    private long deadline;
    private int attempts;
    private String pendingToken;
    private String pendingName;
    private String pendingAddress;
    private boolean sharing;
    private boolean settingsUnreadable;

    private static final class Device {
        final String name;
        long seen = System.nanoTime() - ONLINE_WINDOW;

        Device(final String name) { this.name = name; }
    }

    DevicePairing(final Path settings) {
        this.settings = settings;
        if (!Files.exists(settings)) return;
        final var saved = new Properties();
        try (var input = Files.newInputStream(settings)) {
            saved.load(input);
        } catch (final IOException | IllegalArgumentException error) {
            settingsUnreadable = true;
            return;
        }
        final String address = saved.getProperty("address", "");
        if (address.matches("[0-9.]{7,15}")) preferredAddress = address;
        sharing = Boolean.parseBoolean(saved.getProperty("sharing"));
        saved.stringPropertyNames().stream().sorted()
            .filter(key -> key.matches("[0-9a-f]{64}"))
            .limit(MAX_DEVICES)
            .forEach(key -> devices.put(key, new Device(deviceName(saved.getProperty(key)))));
    }

    record Network(String label, InterfaceAddress address) {
        String ip() { return address.getAddress().getHostAddress(); }
    }

    static List<Network> networks(final boolean hardwareLabels) throws IOException {
        final Map<String, String> labels = hardwareLabels ? macNetworkLabels() : Map.of();
        final List<Network> networks = new ArrayList<>();
        for (final NetworkInterface adapter : NetworkInterface.networkInterfaces().toList()) {
            if (!adapter.isUp() || adapter.isLoopback() || adapter.isVirtual() || adapter.isPointToPoint()) continue;
            final String name = adapter.getName();
            final String label = labels.getOrDefault(name,
                name.startsWith("wl") ? "Wi-Fi" : name.startsWith("eth") || name.startsWith("enp")
                    ? "Ethernet" : adapter.getDisplayName());
            for (final InterfaceAddress candidate : adapter.getInterfaceAddresses()) {
                if (candidate.getAddress() instanceof Inet4Address ipv4
                        && (ipv4.isSiteLocalAddress() || ipv4.isLinkLocalAddress())) {
                    networks.add(new Network(label == null || label.equals(name) ? "Local network" : label, candidate));
                }
            }
        }
        return networks;
    }

    private static Map<String, String> macNetworkLabels() {
        if (!System.getProperty("os.name").startsWith("Mac")) return Map.of();
        final Map<String, String> labels = new HashMap<>();
        String label = "";
        for (final String line : macCommand("/usr/sbin/networksetup", "-listallhardwareports").lines().toList()) {
            if (line.startsWith("Hardware Port: ")) label = line.substring(15).strip();
            if (line.startsWith("Device: ") && !label.isEmpty()) labels.put(line.substring(8).strip(), label);
        }
        final var interfaces = Pattern.compile("\\+-o (en[0-9]+) +<class IOEthernetInterface").matcher(
            macCommand("/usr/sbin/ioreg", "-r", "-c", "AppleUSBNCMData", "-w", "0"));
        while (interfaces.find()) labels.put(interfaces.group(1), "USB");
        return labels;
    }

    private static String macCommand(final String... command) {
        try {
            final Process process = new ProcessBuilder(command).redirectError(ProcessBuilder.Redirect.DISCARD).start();
            if (!process.waitFor(750, TimeUnit.MILLISECONDS)) {
                process.destroyForcibly();
                return "";
            }
            if (process.exitValue() != 0) return "";
            try (var input = process.getInputStream()) {
                return new String(input.readAllBytes(), StandardCharsets.UTF_8);
            }
        } catch (final IOException error) {
            return "";
        } catch (final InterruptedException error) {
            Thread.currentThread().interrupt();
            return "";
        }
    }

    synchronized void restore(final HttpHandler handler) throws IOException {
        if (sharing && preferredAddress != null && !devices.isEmpty()) listen(handler, preferredAddress);
    }

    synchronized void start(final HttpHandler handler, final String ip) throws IOException {
        checkSettings();
        expirePairing();
        if (code != null) return;
        if (devices.size() >= MAX_DEVICES) throw new IOException("Forget a device before adding another.");
        final String address = ip == null ? preferredAddress : ip;
        if (listener == null) listen(handler, address);
        code = String.format(Locale.ROOT, "%06d", RANDOM.nextInt(1_000_000));
        deadline = System.nanoTime() + PAIRING_WINDOW;
    }

    synchronized void resume(final HttpHandler handler, final String ip) throws IOException {
        checkSettings();
        if (listener != null) return;
        if (devices.isEmpty()) throw new IOException("Add a device first.");
        listen(handler, ip == null ? preferredAddress : ip);
        final String address = network.getAddress().getHostAddress();
        try {
            save(devices, address, true);
        } catch (final IOException error) {
            close();
            throw error;
        }
        preferredAddress = address;
        sharing = true;
    }

    private void listen(final HttpHandler handler, final String ip) throws IOException {
        final var selected = networks(false).stream().filter(candidate -> candidate.ip().equals(ip))
            .findFirst().orElseThrow(() -> new IOException("The selected connection is unavailable."));
        final HttpServer server;
        try {
            server = HttpServer.create(new InetSocketAddress(selected.address().getAddress(), LAN_PORT), 8);
        } catch (final IOException error) {
            throw new IOException("Could not open port " + LAN_PORT + " on that connection.", error);
        }
        server.createContext("/", handler);
        network = selected.address();
        listener = server;
        server.start();
    }

    synchronized boolean accepts(final HttpExchange exchange) {
        expirePairing();
        if (listener == null || !host().equals(exchange.getRequestHeaders().getFirst("Host"))) return false;
        final InetAddress address = exchange.getRemoteAddress().getAddress();
        if (!(address instanceof Inet4Address) || !onSubnet(address)) return false;
        final String origin = exchange.getRequestHeaders().getFirst("Origin");
        return (origin == null && !exchange.getRequestMethod().equals("POST"))
            || ("http://" + host()).equals(origin);
    }

    synchronized String request(final HttpExchange exchange, final byte[] candidate, final String name) {
        expirePairing();
        if (code == null || pendingToken != null || attempts >= 10 || authorized(exchange)) return null;
        attempts++;
        if (!MessageDigest.isEqual(code.getBytes(StandardCharsets.US_ASCII), candidate)) return null;
        pendingAddress = exchange.getRemoteAddress().getAddress().getHostAddress();
        pendingName = deviceName(name);
        final String token = HexFormat.of().formatHex(RANDOM.generateSeed(32));
        pendingToken = digest(token);
        return token;
    }

    synchronized void approve() throws IOException {
        expirePairing();
        if (pendingToken == null) throw new IOException("This pairing request has expired.");
        final String address = network.getAddress().getHostAddress();
        final var updated = new LinkedHashMap<>(devices);
        updated.put(pendingToken, new Device(pendingName));
        save(updated, address, true);
        devices.putAll(updated);
        sharing = true;
        preferredAddress = address;
        clearRequest();
    }

    synchronized void forget(final String id) throws IOException {
        final var updated = new LinkedHashMap<>(devices);
        if (!updated.keySet().removeIf(key -> deviceId(key).equals(id))) return;
        final boolean keepSharing = sharing && !updated.isEmpty();
        save(updated, preferredAddress, keepSharing);
        devices.keySet().retainAll(updated.keySet());
        sharing = keepSharing;
        if (!sharing) close();
    }

    synchronized void pause() throws IOException {
        save(devices, preferredAddress, false);
        sharing = false;
        close();
    }

    synchronized void cancel() {
        clearRequest();
        if (!sharing || devices.isEmpty()) close();
    }

    synchronized boolean authorized(final HttpExchange exchange) {
        return approvedToken(exchange) != null;
    }

    synchronized void renewCookie(final HttpExchange exchange) {
        final String token = approvedToken(exchange);
        if (token != null) setCookie(exchange, token);
    }

    static void setCookie(final HttpExchange exchange, final String token) {
        exchange.getResponseHeaders().set("Set-Cookie",
            COOKIE + "=" + token + "; Path=/; SameSite=Strict; HttpOnly; Max-Age=" + COOKIE_MAX_AGE);
    }

    private String approvedToken(final HttpExchange exchange) {
        if (listener == null || !sharing) return null;
        final String cookies = exchange.getRequestHeaders().getFirst("Cookie");
        if (cookies == null) return null;
        for (final String cookie : cookies.split(";")) {
            final String field = cookie.strip();
            if (!field.startsWith(COOKIE + "=")) continue;
            final String token = field.substring(COOKIE.length() + 1);
            if (token.length() != 64) continue;
            final Device device = devices.get(digest(token));
            if (device == null) continue;
            device.seen = System.nanoTime();
            return token;
        }
        return null;
    }

    synchronized String status() {
        expirePairing();
        final String status = listener == null ? "off" : pendingToken != null ? "requested"
            : code != null ? "waiting" : "connected";
        final var listed = new StringJoiner(",", "[", "]");
        devices.forEach((key, device) -> listed.add("{\"id\":\"" + deviceId(key) + "\",\"name\":\"" + device.name
            + "\",\"online\":" + (listener != null && System.nanoTime() - device.seen < ONLINE_WINDOW) + "}"));
        final String url = listener == null ? "" : ",\"url\":\"http://" + host() + "/\"";
        final String address = preferredAddress == null ? "" : ",\"address\":\"" + preferredAddress + "\"";
        final String request = pendingToken == null ? "" : ",\"device\":\"" + pendingName + " · " + pendingAddress + "\"";
        final String pairingCode = "waiting".equals(status) ? ",\"code\":\"" + code + "\"" : "";
        return "{\"status\":\"" + status + "\",\"devices\":" + listed + url + address + request + pairingCode + "}";
    }

    private void checkSettings() throws IOException {
        if (settingsUnreadable) throw new IOException("Saved device settings could not be read.");
    }

    private void save(final Map<String, Device> updated, final String address, final boolean enabled) throws IOException {
        checkSettings();
        final var saved = new Properties();
        if (address != null) saved.setProperty("address", address);
        saved.setProperty("sharing", Boolean.toString(enabled));
        updated.forEach((key, device) -> saved.setProperty(key, device.name));
        Files.createDirectories(settings.getParent());
        final Path temporary = Files.createTempFile(settings.getParent(), "devices-", ".tmp");
        try {
            try (var output = Files.newOutputStream(temporary)) {
                saved.store(output, null);
            }
            Files.move(temporary, settings, StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
        } finally {
            Files.deleteIfExists(temporary);
        }
    }

    private static String digest(final String token) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256")
                .digest(token.getBytes(StandardCharsets.US_ASCII)));
        } catch (final NoSuchAlgorithmException error) {
            throw new AssertionError(error);
        }
    }

    private static String deviceId(final String key) { return key.substring(0, 20); }

    private static String deviceName(final String name) {
        if (name == null || name.length() > 32 || !name.matches("[a-zA-Z0-9][a-zA-Z0-9 ._-]*")) return "Browser";
        return name.strip();
    }

    private String host() { return network.getAddress().getHostAddress() + ":" + LAN_PORT; }

    private void expirePairing() {
        if (code != null && System.nanoTime() - deadline >= 0) cancel();
    }

    private void clearRequest() {
        code = null;
        pendingToken = null;
        pendingName = null;
        pendingAddress = null;
        attempts = 0;
    }

    private boolean onSubnet(final InetAddress address) {
        final byte[] peer = address.getAddress();
        final byte[] local = network.getAddress().getAddress();
        for (int bit = 0; bit < network.getNetworkPrefixLength(); bit++) {
            if (((peer[bit / 8] ^ local[bit / 8]) & (128 >> bit % 8)) != 0) return false;
        }
        return true;
    }

    @Override
    public synchronized void close() {
        if (listener != null) listener.stop(0);
        listener = null;
        network = null;
        clearRequest();
        for (final Device device : devices.values()) device.seen = System.nanoTime() - ONLINE_WINDOW;
    }
}
