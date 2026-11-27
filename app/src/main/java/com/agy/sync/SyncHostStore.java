package com.agy.sync;

import android.content.Context;
import android.content.SharedPreferences;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

/**
 * Persists paired Desktop Companion hosts in SharedPreferences (supports LAN + Cloud Relay).
 */
public final class SyncHostStore {

    private static final String PREFS_NAME = "agy_remote_sync";
    private static final String KEY_HOSTS = "hosts_json";

    public static final class HostRecord {
        public final String hostId;
        public final String hostname;
        public final String baseUrl;
        public final String remoteUrl;
        public final String token;
        public final String relayUrl;
        public final String relayToken;

        public HostRecord(String hostId, String hostname, String baseUrl, String token) {
            this(hostId, hostname, baseUrl, "", token, "", "");
        }

        public HostRecord(String hostId, String hostname, String baseUrl, String remoteUrl, String token) {
            this(hostId, hostname, baseUrl, remoteUrl, token, "", "");
        }

        public HostRecord(String hostId, String hostname, String baseUrl, String token,
                          String relayUrl, String relayToken) {
            this(hostId, hostname, baseUrl, "", token, relayUrl, relayToken);
        }

        public HostRecord(String hostId, String hostname, String baseUrl, String remoteUrl,
                          String token, String relayUrl, String relayToken) {
            this.hostId = hostId;
            this.hostname = hostname;
            this.baseUrl = baseUrl != null ? baseUrl : "";
            this.remoteUrl = remoteUrl != null ? remoteUrl : "";
            this.token = token != null ? token : "";
            this.relayUrl = relayUrl != null ? relayUrl : "";
            this.relayToken = relayToken != null ? relayToken : "";
        }

        public JSONObject toJson() throws JSONException {
            JSONObject obj = new JSONObject();
            obj.put("hostId", hostId);
            obj.put("hostname", hostname);
            obj.put("baseUrl", baseUrl);
            obj.put("remoteUrl", remoteUrl);
            obj.put("token", token);
            obj.put("relayUrl", relayUrl);
            obj.put("relayToken", relayToken);
            return obj;
        }

        public static HostRecord fromJson(JSONObject obj) {
            return new HostRecord(
                    obj.optString("hostId", ""),
                    obj.optString("hostname", "PC"),
                    obj.optString("baseUrl", ""),
                    obj.optString("remoteUrl", ""),
                    obj.optString("token", ""),
                    obj.optString("relayUrl", ""),
                    obj.optString("relayToken", "")
            );
        }
    }

    private final SharedPreferences prefs;

    public SyncHostStore(Context context) {
        this.prefs = context.getApplicationContext()
                .getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }

    public synchronized List<HostRecord> list() {
        List<HostRecord> out = new ArrayList<>();
        String raw = prefs.getString(KEY_HOSTS, "[]");
        try {
            JSONArray arr = new JSONArray(raw);
            for (int i = 0; i < arr.length(); i++) {
                HostRecord rec = HostRecord.fromJson(arr.getJSONObject(i));
                boolean hasDirect = (!rec.baseUrl.isEmpty() || !rec.remoteUrl.isEmpty()) && !rec.token.isEmpty();
                boolean hasRelay = !rec.relayUrl.isEmpty() && !rec.relayToken.isEmpty();
                if (!rec.hostId.isEmpty() && (hasDirect || hasRelay)) {
                    out.add(rec);
                }
            }
        } catch (JSONException ignored) {
        }
        return out;
    }

    public synchronized void upsert(HostRecord record) {
        List<HostRecord> current = list();
        JSONArray next = new JSONArray();
        boolean replaced = false;
        try {
            for (HostRecord existing : current) {
                if (existing.hostId.equals(record.hostId)) {
                    HostRecord merged = new HostRecord(
                            record.hostId,
                            record.hostname,
                            !record.baseUrl.isEmpty() ? record.baseUrl : existing.baseUrl,
                            !record.remoteUrl.isEmpty() ? record.remoteUrl : existing.remoteUrl,
                            !record.token.isEmpty() ? record.token : existing.token,
                            !record.relayUrl.isEmpty() ? record.relayUrl : existing.relayUrl,
                            !record.relayToken.isEmpty() ? record.relayToken : existing.relayToken
                    );
                    next.put(merged.toJson());
                    replaced = true;
                } else {
                    next.put(existing.toJson());
                }
            }
            if (!replaced) {
                next.put(record.toJson());
            }
            prefs.edit().putString(KEY_HOSTS, next.toString()).apply();
        } catch (JSONException ignored) {
        }
    }

    public synchronized void remove(String hostId) {
        List<HostRecord> current = list();
        JSONArray next = new JSONArray();
        try {
            for (HostRecord existing : current) {
                if (!existing.hostId.equals(hostId)) {
                    next.put(existing.toJson());
                }
            }
            prefs.edit().putString(KEY_HOSTS, next.toString()).apply();
        } catch (JSONException ignored) {
        }
    }
}
