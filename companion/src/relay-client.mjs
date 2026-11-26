/**
 * Outbound WebSocket uplink from Desktop Companion to the optional Cloud Relay.
 */
export class RelayUplink {
  constructor({ relayUrl, googleIdToken, hostId, hostname, lanUrl, onRpcRequest }) {
    this.relayUrl = relayUrl.replace(/\/+$/, '');
    this.googleIdToken = googleIdToken;
    this.hostId = hostId;
    this.hostname = hostname;
    this.lanUrl = lanUrl;
    this.onRpcRequest = onRpcRequest;
    this.ws = null;
    this.closed = false;
    this.reconnectTimer = null;
  }

  async start() {
    if (this.closed) return;
    try {
      const regRes = await fetch(`${this.relayUrl}/api/hosts/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          googleIdToken: this.googleIdToken,
          hostId: this.hostId,
          hostname: this.hostname,
          lanUrl: this.lanUrl,
        }),
        signal: AbortSignal.timeout(5000),
      });
      const reg = await regRes.json();
      if (!reg.ok || !reg.relayToken) {
        throw new Error(reg.error || 'Relay registration failed');
      }

      const wsBase = this.relayUrl.replace(/^http:/i, 'ws:').replace(/^https:/i, 'wss:');
      const ws = new WebSocket(`${wsBase}/ws/relay?token=${encodeURIComponent(reg.relayToken)}`);
      this.ws = ws;

      ws.addEventListener('message', async (ev) => {
        try {
          const msg = JSON.parse(String(ev.data));
          if (msg.type === 'rpc_request' && this.onRpcRequest) {
            const result = await this.onRpcRequest(msg);
            this.send({ type: 'rpc_response', requestId: msg.requestId, ...result });
          }
        } catch {
          // Ignore malformed relay messages
        }
      });

      ws.addEventListener('close', () => {
        if (this.ws === ws) this.ws = null;
        if (!this.closed) {
          this.reconnectTimer = setTimeout(() => this.start(), 3000);
        }
      });

      ws.addEventListener('error', () => {
        // Close handler schedules reconnect
      });
    } catch {
      if (!this.closed) {
        this.reconnectTimer = setTimeout(() => this.start(), 5000);
      }
    }
  }

  send(event) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(event));
    }
  }

  close() {
    this.closed = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this.ws) this.ws.close();
  }
}
