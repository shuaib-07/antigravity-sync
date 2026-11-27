package com.agy.sync;

import android.util.Base64;
import android.util.Log;

import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.net.URI;
import java.net.URLEncoder;
import java.nio.charset.Charset;
import java.security.SecureRandom;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

import javax.net.ssl.SSLSocketFactory;

/**
 * Hybrid WebSocket + HTTP client for a Desktop Companion host (tries LAN first, falls back to Relay).
 */
public final class RemoteSyncClient {

    private static final String TAG = "RemoteSyncClient";
    private static final Charset UTF8 = Charset.forName("UTF-8");

    public interface Listener {
        void onConnected(String hostId);
        void onDisconnected(String hostId, String reason);
        void onEvent(String hostId, JSONObject event);
    }

    private final SyncHostStore.HostRecord host;
    private final Listener listener;
    private final AtomicBoolean running = new AtomicBoolean(false);
    private volatile Socket activeSocket;
    private volatile OutputStream activeOut;
    private volatile boolean viaRelay;
    private volatile String activeBaseUrl = "";
    private Thread workerThread;
    private final Map<String, CountDownLatch> pendingRpcLatches = new ConcurrentHashMap<>();
    private final Map<String, JSONObject> pendingRpcResults = new ConcurrentHashMap<>();

    public RemoteSyncClient(SyncHostStore.HostRecord host, Listener listener) {
        this.host = host;
        this.listener = listener;
    }

    public SyncHostStore.HostRecord getHost() {
        return host;
    }

    public boolean isViaRelay() {
        return viaRelay;
    }

    public String getActiveBaseUrl() {
        return activeBaseUrl;
    }

    public void start() {
        if (!running.compareAndSet(false, true)) {
            return;
        }
        workerThread = new Thread(this::runLoop, "RemoteSync-" + host.hostname);
        workerThread.setDaemon(true);
        workerThread.start();
    }

    public void stop() {
        running.set(false);
        closeQuietly(activeSocket);
        if (workerThread != null) {
            workerThread.interrupt();
        }
    }

    public JSONObject sendRpcRequest(String method, String conversationId, String text) throws Exception {
        OutputStream out = activeOut;
        if (out == null) {
            throw new IOException("Relay socket not connected");
        }
        String reqId = UUID.randomUUID().toString();
        JSONObject req = new JSONObject();
        req.put("type", "rpc_request");
        req.put("requestId", reqId);
        req.put("method", method);
        req.put("conversationId", conversationId);
        if (text != null) {
            req.put("text", text);
        }

        CountDownLatch latch = new CountDownLatch(1);
        pendingRpcLatches.put(reqId, latch);
        synchronized (this) {
            sendMaskedFrame(out, 0x1, req.toString().getBytes(UTF8));
        }
        boolean ok = latch.await(8, TimeUnit.SECONDS);
        pendingRpcLatches.remove(reqId);
        JSONObject res = pendingRpcResults.remove(reqId);
        if (!ok || res == null) {
            throw new IOException("Relay RPC timeout");
        }
        return res;
    }

    private void runLoop() {
        long backoffMs = 1500;
        while (running.get()) {
            try {
                boolean connected = false;
                String wsPath = "/ws?token=" + URLEncoder.encode(host.token, "UTF-8");
                if (!host.baseUrl.isEmpty() && !host.token.isEmpty()) {
                    try {
                        viaRelay = false;
                        activeBaseUrl = host.baseUrl;
                        connectAndRead(host.baseUrl, wsPath, 1800);
                        connected = true;
                    } catch (Exception lanErr) {
                        Log.d(TAG, "LAN connect failed for " + host.hostname + ": " + lanErr.getMessage());
                    }
                }
                if (!connected && !host.remoteUrl.isEmpty() && !host.remoteUrl.equals(host.baseUrl) && !host.token.isEmpty() && running.get()) {
                    try {
                        viaRelay = false;
                        activeBaseUrl = host.remoteUrl;
                        connectAndRead(host.remoteUrl, wsPath, 3000);
                        connected = true;
                    } catch (Exception remoteErr) {
                        Log.d(TAG, "Remote connect failed for " + host.hostname + ": " + remoteErr.getMessage());
                    }
                }
                if (!connected && !host.relayUrl.isEmpty() && !host.relayToken.isEmpty() && running.get()) {
                    viaRelay = true;
                    activeBaseUrl = "";
                    connectAndRead(host.relayUrl, "/ws/relay?token=" + URLEncoder.encode(host.relayToken, "UTF-8"), 5000);
                }
                backoffMs = 1500;
            } catch (Exception e) {
                Log.w(TAG, "Sync connection lost for " + host.hostname + ": " + e.getMessage());
                listener.onDisconnected(host.hostId, e.getMessage());
            }
            if (!running.get()) {
                break;
            }
            try {
                Thread.sleep(backoffMs);
            } catch (InterruptedException ignored) {
                break;
            }
            backoffMs = Math.min(backoffMs * 2, 15000);
        }
    }

    private void connectAndRead(String baseUrl, String pathAndQuery, int timeoutMs) throws Exception {
        URI uri = URI.create(baseUrl);
        boolean tls = "https".equalsIgnoreCase(uri.getScheme()) || "wss".equalsIgnoreCase(uri.getScheme());
        String targetHost = uri.getHost();
        int port = uri.getPort() > 0 ? uri.getPort() : (tls ? 443 : 47820);

        Socket socket = new Socket();
        socket.connect(new InetSocketAddress(targetHost, port), timeoutMs);
        if (tls) {
            socket = ((SSLSocketFactory) SSLSocketFactory.getDefault()).createSocket(socket, targetHost, port, true);
        }
        socket.setSoTimeout(0);
        activeSocket = socket;

        try {
            OutputStream out = socket.getOutputStream();
            activeOut = out;
            BufferedInputStream in = new BufferedInputStream(socket.getInputStream());

            byte[] keyBytes = new byte[16];
            new SecureRandom().nextBytes(keyBytes);
            String wsKey = Base64.encodeToString(keyBytes, Base64.NO_WRAP);

            String handshake = "GET " + pathAndQuery + " HTTP/1.1\r\n"
                    + "Host: " + targetHost + ":" + port + "\r\n"
                    + "Upgrade: websocket\r\n"
                    + "Connection: Upgrade\r\n"
                    + "Sec-WebSocket-Key: " + wsKey + "\r\n"
                    + "Sec-WebSocket-Version: 13\r\n\r\n";
            out.write(handshake.getBytes(UTF8));
            out.flush();

            String headerBlock = readHttpHeaders(in);
            if (!headerBlock.contains("101")) {
                throw new IOException("WebSocket upgrade rejected: " + headerBlock.split("\r\n")[0]);
            }

            listener.onConnected(host.hostId);
            readFrames(in, out);
        } finally {
            activeOut = null;
            closeQuietly(socket);
            activeSocket = null;
        }
    }

    private void readFrames(InputStream in, OutputStream out) throws Exception {
        while (running.get()) {
            int b0 = in.read();
            if (b0 < 0) return;
            int b1 = in.read();
            if (b1 < 0) return;

            int opcode = b0 & 0x0f;
            boolean masked = (b1 & 0x80) != 0;
            long len = b1 & 0x7f;

            if (len == 126) {
                int h = in.read();
                int l = in.read();
                if (h < 0 || l < 0) return;
                len = ((h & 0xff) << 8) | (l & 0xff);
            } else if (len == 127) {
                byte[] ext = readExact(in, 8);
                len = 0;
                for (int i = 0; i < 8; i++) {
                    len = (len << 8) | (ext[i] & 0xff);
                }
            }

            byte[] mask = masked ? readExact(in, 4) : null;
            byte[] payload = readExact(in, (int) len);
            if (masked && mask != null) {
                for (int i = 0; i < payload.length; i++) {
                    payload[i] ^= mask[i % 4];
                }
            }

            if (opcode == 0x8) {
                return;
            } else if (opcode == 0x9) {
                synchronized (this) {
                    sendMaskedFrame(out, 0xA, payload);
                }
            } else if (opcode == 0x1) {
                String text = new String(payload, UTF8);
                try {
                    JSONObject obj = new JSONObject(text);
                    if ("rpc_response".equals(obj.optString("type"))) {
                        String reqId = obj.optString("requestId");
                        CountDownLatch latch = pendingRpcLatches.get(reqId);
                        if (latch != null) {
                            pendingRpcResults.put(reqId, obj);
                            latch.countDown();
                        }
                    } else {
                        listener.onEvent(host.hostId, obj);
                    }
                } catch (Exception ignored) {
                }
            }
        }
    }

    private static void sendMaskedFrame(OutputStream out, int opcode, byte[] payload) throws IOException {
        byte[] mask = new byte[4];
        new SecureRandom().nextBytes(mask);
        ByteArrayOutputStream frame = new ByteArrayOutputStream();
        frame.write(0x80 | opcode);
        if (payload.length < 126) {
            frame.write(0x80 | payload.length);
        } else if (payload.length < 65536) {
            frame.write(0x80 | 126);
            frame.write((payload.length >> 8) & 0xff);
            frame.write(payload.length & 0xff);
        } else {
            frame.write(0x80 | 127);
            for (int i = 7; i >= 0; i--) {
                frame.write((int) ((payload.length >> (8 * i)) & 0xff));
            }
        }
        frame.write(mask);
        for (int i = 0; i < payload.length; i++) {
            frame.write(payload[i] ^ mask[i % 4]);
        }
        out.write(frame.toByteArray());
        out.flush();
    }

    private static String readHttpHeaders(InputStream in) throws IOException {
        ByteArrayOutputStream buf = new ByteArrayOutputStream();
        int prev3 = 0, prev2 = 0, prev1 = 0;
        while (true) {
            int b = in.read();
            if (b < 0) throw new IOException("EOF during WebSocket handshake");
            buf.write(b);
            if (prev3 == '\r' && prev2 == '\n' && prev1 == '\r' && b == '\n') {
                return new String(buf.toByteArray(), UTF8);
            }
            prev3 = prev2;
            prev2 = prev1;
            prev1 = b;
        }
    }

    private static byte[] readExact(InputStream in, int len) throws IOException {
        byte[] buf = new byte[len];
        int off = 0;
        while (off < len) {
            int n = in.read(buf, off, len - off);
            if (n < 0) throw new IOException("Unexpected EOF");
            off += n;
        }
        return buf;
    }

    private static void closeQuietly(Socket s) {
        if (s != null) {
            try {
                s.close();
            } catch (IOException ignored) {
            }
        }
    }

    public static JSONObject postJson(String urlStr, String bearerToken, JSONObject body) throws Exception {
        HttpURLConnection conn = (HttpURLConnection) URI.create(urlStr).toURL().openConnection();
        conn.setRequestMethod("POST");
        conn.setConnectTimeout(3000);
        conn.setReadTimeout(8000);
        conn.setDoOutput(true);
        conn.setRequestProperty("Content-Type", "application/json");
        if (bearerToken != null && !bearerToken.isEmpty()) {
            conn.setRequestProperty("Authorization", "Bearer " + bearerToken);
        }
        byte[] bytes = body.toString().getBytes(UTF8);
        try (OutputStream os = conn.getOutputStream()) {
            os.write(bytes);
        }
        int code = conn.getResponseCode();
        InputStream stream = code >= 400 ? conn.getErrorStream() : conn.getInputStream();
        ByteArrayOutputStream resp = new ByteArrayOutputStream();
        if (stream != null) {
            byte[] tmp = new byte[4096];
            int n;
            while ((n = stream.read(tmp)) > 0) {
                resp.write(tmp, 0, n);
            }
            stream.close();
        }
        String raw = new String(resp.toByteArray(), UTF8).trim();
        if (!raw.startsWith("{")) {
            JSONObject err = new JSONObject();
            err.put("ok", false);
            err.put("error", "Tunnel warming up or unreachable (HTTP " + code + "). Wait 5s and retry.");
            return err;
        }
        return new JSONObject(raw);
    }

    public static JSONObject getJson(String urlStr, String bearerToken) throws Exception {
        HttpURLConnection conn = (HttpURLConnection) URI.create(urlStr).toURL().openConnection();
        conn.setRequestMethod("GET");
        conn.setConnectTimeout(3000);
        conn.setReadTimeout(8000);
        if (bearerToken != null && !bearerToken.isEmpty()) {
            conn.setRequestProperty("Authorization", "Bearer " + bearerToken);
        }
        int code = conn.getResponseCode();
        InputStream stream = code >= 400 ? conn.getErrorStream() : conn.getInputStream();
        ByteArrayOutputStream resp = new ByteArrayOutputStream();
        if (stream != null) {
            byte[] tmp = new byte[4096];
            int n;
            while ((n = stream.read(tmp)) > 0) {
                resp.write(tmp, 0, n);
            }
            stream.close();
        }
        String raw = new String(resp.toByteArray(), UTF8).trim();
        if (!raw.startsWith("{")) {
            JSONObject err = new JSONObject();
            err.put("ok", false);
            err.put("error", "Unexpected non-JSON response (HTTP " + code + ")");
            return err;
        }
        return new JSONObject(raw);
    }
}
