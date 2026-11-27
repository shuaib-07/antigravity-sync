package com.agy.sync;

import android.content.Context;
import android.os.Build;
import android.util.Log;

import com.agy.gateway.handlers.NotificationHandler;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Coordinates paired Desktop Companion connections (LAN + Cloud Relay fallback),
 * caches remote sessions, and triggers clickable native Android notifications.
 */
public final class RemoteSyncManager implements RemoteSyncClient.Listener {

    private static final String TAG = "RemoteSyncManager";
    private static volatile RemoteSyncManager instance;

    private final SyncHostStore store;
    private final NotificationHandler notifications;
    private final Map<String, RemoteSyncClient> clients = new ConcurrentHashMap<>();
    private final Map<String, Boolean> connectionState = new ConcurrentHashMap<>();
    private final Map<String, JSONArray> hostHubs = new ConcurrentHashMap<>();
    private final Map<String, JSONArray> hostSessions = new ConcurrentHashMap<>();
    private final Map<String, JSONArray> transcripts = new ConcurrentHashMap<>();

    public static synchronized RemoteSyncManager getInstance(Context context) {
        if (instance == null) {
            instance = new RemoteSyncManager(context.getApplicationContext());
        }
        return instance;
    }

    private RemoteSyncManager(Context context) {
        this.store = new SyncHostStore(context);
        this.notifications = new NotificationHandler(context);
    }

    public synchronized void startAll() {
        for (SyncHostStore.HostRecord host : store.list()) {
            connectHost(host);
        }
    }

    public synchronized void stopAll() {
        for (RemoteSyncClient client : clients.values()) {
            client.stop();
        }
        clients.clear();
        connectionState.clear();
    }

    private void connectHost(SyncHostStore.HostRecord host) {
        RemoteSyncClient existing = clients.remove(host.hostId);
        if (existing != null) {
            existing.stop();
        }
        RemoteSyncClient client = new RemoteSyncClient(host, this);
        clients.put(host.hostId, client);
        client.start();
    }

    private static String normalizeUrl(String raw) {
        if (raw == null) return "";
        String t = raw.trim();
        while (t.endsWith("/")) {
            t = t.substring(0, t.length() - 1);
        }
        return t;
    }

    public JSONObject pairWithCode(String baseUrl, String code) {
        return pairWithCode(baseUrl, "", code);
    }

    public JSONObject pairWithCode(String lanUrl, String remoteUrl, String code) {
        JSONObject out = new JSONObject();
        try {
            String normLan = normalizeUrl(lanUrl);
            String normRemote = normalizeUrl(remoteUrl);
            JSONObject body = new JSONObject();
            body.put("code", code.trim());
            body.put("deviceName", Build.MODEL != null ? Build.MODEL : "Android");

            JSONObject resp = null;
            Exception lastErr = null;
            if (!normLan.isEmpty()) {
                try {
                    resp = RemoteSyncClient.postJson(normLan + "/pair", null, body);
                } catch (Exception e) {
                    lastErr = e;
                }
            }
            if ((resp == null || !resp.optBoolean("ok", false)) && !normRemote.isEmpty() && !normRemote.equals(normLan)) {
                try {
                    resp = RemoteSyncClient.postJson(normRemote + "/pair", null, body);
                } catch (Exception e) {
                    lastErr = e;
                }
            }
            if (resp == null) {
                throw lastErr != null ? lastErr : new IllegalArgumentException("No URL provided");
            }
            if (!resp.optBoolean("ok", false)) {
                return resp;
            }
            String storedLan = normLan;
            String storedRemote = normRemote;
            if (storedRemote.isEmpty() && (storedLan.startsWith("http://100.") || storedLan.contains(".trycloudflare.com"))) {
                storedRemote = storedLan;
                storedLan = "";
            }
            SyncHostStore.HostRecord rec = new SyncHostStore.HostRecord(
                    resp.getString("hostId"),
                    resp.optString("hostname", "PC"),
                    storedLan,
                    storedRemote,
                    resp.getString("token")
            );
            store.upsert(rec);
            connectHost(rec);
            out.put("ok", true);
            out.put("hostId", rec.hostId);
            out.put("hostname", rec.hostname);
        } catch (Exception e) {
            Log.w(TAG, "Pair failed: " + e.getMessage());
            try {
                out.put("ok", false);
                out.put("error", e.getMessage());
            } catch (Exception ignored) {
            }
        }
        return out;
    }

    public JSONObject discoverHostsViaRelay(String relayUrl, String googleIdToken) {
        JSONObject out = new JSONObject();
        try {
            String normalized = relayUrl.endsWith("/") ? relayUrl.substring(0, relayUrl.length() - 1) : relayUrl;
            JSONObject resp = RemoteSyncClient.getJson(normalized + "/api/hosts", googleIdToken.trim());
            if (!resp.optBoolean("ok", false)) {
                return resp;
            }
            JSONArray hosts = resp.optJSONArray("hosts");
            int added = 0;
            if (hosts != null) {
                for (int i = 0; i < hosts.length(); i++) {
                    JSONObject h = hosts.getJSONObject(i);
                    SyncHostStore.HostRecord rec = new SyncHostStore.HostRecord(
                            h.getString("hostId"),
                            h.optString("hostname", "PC"),
                            h.optString("lanUrl", ""),
                            "",
                            normalized,
                            h.optString("relayToken", "")
                    );
                    store.upsert(rec);
                    connectHost(rec);
                    added++;
                }
            }
            out.put("ok", true);
            out.put("count", added);
        } catch (Exception e) {
            Log.w(TAG, "Relay discovery failed: " + e.getMessage());
            try {
                out.put("ok", false);
                out.put("error", e.getMessage());
            } catch (Exception ignored) {
            }
        }
        return out;
    }

    public void removeHost(String hostId) {
        RemoteSyncClient existing = clients.remove(hostId);
        if (existing != null) {
            existing.stop();
        }
        connectionState.remove(hostId);
        hostSessions.remove(hostId);
        store.remove(hostId);
    }

    private static String pickActiveHttpBase(RemoteSyncClient client) {
        String active = client.getActiveBaseUrl();
        if (active != null && !active.isEmpty()) return active;
        if (!client.getHost().baseUrl.isEmpty()) return client.getHost().baseUrl;
        return client.getHost().remoteUrl;
    }

    public JSONObject sendPrompt(String hostId, String conversationId, String text) {
        RemoteSyncClient client = clients.get(hostId);
        JSONObject err = new JSONObject();
        if (client == null) {
            try {
                err.put("ok", false);
                err.put("error", "Host not connected");
            } catch (Exception ignored) {
            }
            return err;
        }
        String httpBase = pickActiveHttpBase(client);
        if (!httpBase.isEmpty() && !client.getHost().token.isEmpty() && !client.isViaRelay()) {
            try {
                JSONObject body = new JSONObject();
                body.put("text", text);
                return RemoteSyncClient.postJson(
                        httpBase + "/sessions/" + conversationId + "/prompt",
                        client.getHost().token,
                        body
                );
            } catch (Exception ignored) {
            }
        }
        try {
            return client.sendRpcRequest("send_prompt", conversationId, text);
        } catch (Exception e) {
            try {
                err.put("ok", false);
                err.put("error", e.getMessage());
            } catch (Exception ignored) {
            }
            return err;
        }
    }

    public JSONObject fetchTranscript(String hostId, String conversationId) {
        RemoteSyncClient client = clients.get(hostId);
        if (client == null) {
            return new JSONObject();
        }
        String httpBase = pickActiveHttpBase(client);
        if (!httpBase.isEmpty() && !client.getHost().token.isEmpty() && !client.isViaRelay()) {
            try {
                JSONObject resp = RemoteSyncClient.getJson(
                        httpBase + "/sessions/" + conversationId + "/transcript?offset=0",
                        client.getHost().token
                );
                JSONArray entries = resp.optJSONArray("entries");
                if (entries != null) {
                    transcripts.put(conversationId, entries);
                }
                return resp;
            } catch (Exception ignored) {
            }
        }
        try {
            JSONObject resp = client.sendRpcRequest("get_transcript", conversationId, null);
            JSONArray entries = resp.optJSONArray("entries");
            if (entries != null) {
                transcripts.put(conversationId, entries);
            }
            return resp;
        } catch (Exception e) {
            return new JSONObject();
        }
    }

    public String getStateJson() {
        JSONObject root = new JSONObject();
        JSONArray hostsArr = new JSONArray();
        try {
            for (SyncHostStore.HostRecord host : store.list()) {
                JSONObject h = new JSONObject();
                h.put("hostId", host.hostId);
                h.put("hostname", host.hostname);
                h.put("baseUrl", host.baseUrl);
                h.put("remoteUrl", host.remoteUrl);
                h.put("token", host.token);
                h.put("relayUrl", host.relayUrl);
                RemoteSyncClient client = clients.get(host.hostId);
                h.put("activeUrl", client != null ? client.getActiveBaseUrl() : "");
                h.put("viaRelay", client != null && client.isViaRelay());
                h.put("connected", Boolean.TRUE.equals(connectionState.get(host.hostId)));
                JSONArray hubs = hostHubs.get(host.hostId);
                h.put("hubs", hubs != null ? hubs : new JSONArray());
                JSONArray sessions = hostSessions.get(host.hostId);
                h.put("sessions", sessions != null ? sessions : new JSONArray());
                hostsArr.put(h);
            }
            root.put("hosts", hostsArr);
        } catch (Exception ignored) {
        }
        return root.toString();
    }

    @Override
    public void onConnected(String hostId) {
        connectionState.put(hostId, true);
    }

    @Override
    public void onDisconnected(String hostId, String reason) {
        connectionState.put(hostId, false);
    }

    @Override
    public void onEvent(String hostId, JSONObject event) {
        String type = event.optString("type", "");
        if ("sessions_snapshot".equals(type)) {
            JSONArray hubs = event.optJSONArray("hubs");
            if (hubs != null) {
                hostHubs.put(hostId, hubs);
            }
            JSONArray sessions = event.optJSONArray("sessions");
            if (sessions != null) {
                hostSessions.put(hostId, sessions);
            }
        } else if ("session_state".equals(type)) {
            handleSessionTransition(hostId, event);
        } else if ("transcript_delta".equals(type)) {
            String convId = event.optString("conversationId", "");
            JSONArray incoming = event.optJSONArray("entries");
            if (!convId.isEmpty() && incoming != null) {
                JSONArray existing = transcripts.get(convId);
                if (existing == null) {
                    existing = new JSONArray();
                }
                for (int i = 0; i < incoming.length(); i++) {
                    existing.put(incoming.opt(i));
                }
                transcripts.put(convId, existing);
            }
        }
    }

    private void handleSessionTransition(String hostId, JSONObject event) {
        String transition = event.optString("transition", "");
        JSONObject session = event.optJSONObject("session");
        if (session == null) return;

        String convId = session.optString("id", "session");
        String title = session.optString("title", "Antigravity Session");
        String ide = session.optString("ide", "desktop");
        int notifId = Math.abs(convId.hashCode());

        try {
            if ("started".equals(transition)) {
                JSONObject payload = new JSONObject();
                payload.put("action", "post");
                payload.put("tag", "agy_remote_" + convId);
                payload.put("id", notifId);
                payload.put("title", "[" + ide + "] " + title);
                payload.put("message", "Session is running on your PC...");
                payload.put("ongoing", true);
                payload.put("progress_mode", "indeterminate");
                payload.put("channel", NotificationHandler.CHANNEL_TASKS);
                payload.put("sync_host_id", hostId);
                payload.put("sync_conv_id", convId);
                notifications.handle(payload);
            } else if ("completed".equals(transition)) {
                JSONObject cancel = new JSONObject();
                cancel.put("action", "cancel");
                cancel.put("tag", "agy_remote_" + convId);
                cancel.put("id", notifId);
                notifications.handle(cancel);

                JSONObject done = new JSONObject();
                done.put("action", "post");
                done.put("tag", "agy_remote_done_" + convId);
                done.put("id", notifId + 1);
                done.put("title", "[" + ide + "] Completed");
                done.put("message", title);
                done.put("ongoing", false);
                done.put("channel", NotificationHandler.CHANNEL_ALERTS);
                done.put("sync_host_id", hostId);
                done.put("sync_conv_id", convId);
                notifications.handle(done);
            }
        } catch (Exception e) {
            Log.w(TAG, "Failed to post remote notification: " + e.getMessage());
        }
    }
}
