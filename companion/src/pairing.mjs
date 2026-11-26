import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { getAntigravityDir } from './discovery.mjs';

const DEFAULT_CODE_TTL_MS = 10 * 60 * 1000;

/**
 * Manages host identity, 6-digit pairing codes, and authorized mobile device tokens.
 */
export class PairingManager {
  constructor(antigravityDir = getAntigravityDir()) {
    this.storePath = path.join(antigravityDir, 'sync_devices.json');
    this.state = {
      hostId: null,
      hostname: os.hostname(),
      devices: {},
    };
    this.activeCode = null;
  }

  async load() {
    try {
      const raw = await fs.readFile(this.storePath, 'utf8');
      const parsed = JSON.parse(raw);
      this.state.hostId = parsed.hostId || crypto.randomUUID();
      this.state.hostname = parsed.hostname || os.hostname();
      this.state.devices = parsed.devices || {};
    } catch {
      this.state.hostId = crypto.randomUUID();
      this.state.hostname = os.hostname();
      this.state.devices = {};
      await this.save();
    }
    return this.state;
  }

  async save() {
    await fs.mkdir(path.dirname(this.storePath), { recursive: true });
    await fs.writeFile(this.storePath, JSON.stringify(this.state, null, 2), 'utf8');
  }

  /**
   * Generates a fresh 6-digit pairing code valid for ttlMs.
   */
  issuePairingCode(ttlMs = DEFAULT_CODE_TTL_MS) {
    const code = String(crypto.randomInt(100000, 1000000));
    this.activeCode = {
      code,
      expiresAt: Date.now() + ttlMs,
    };
    return this.activeCode;
  }

  /**
   * Builds a QR-friendly pairing URI for the Android app.
   */
  buildPairingUri(host, port) {
    if (!this.activeCode || Date.now() > this.activeCode.expiresAt) {
      this.issuePairingCode();
    }
    const params = new URLSearchParams({
      host,
      port: String(port),
      code: this.activeCode.code,
      hostId: this.state.hostId || '',
      name: this.state.hostname || 'PC',
    });
    return `agy-sync://pair?${params.toString()}`;
  }

  /**
   * Exchanges a valid 6-digit pairing code for a scoped device bearer token.
   */
  async redeemCode(code, deviceName = 'Android Device') {
    if (!this.activeCode || Date.now() > this.activeCode.expiresAt) {
      throw new Error('Pairing code expired or not issued');
    }
    if (String(code).trim() !== this.activeCode.code) {
      throw new Error('Invalid pairing code');
    }
    const deviceId = crypto.randomUUID();
    const token = crypto.randomBytes(32).toString('hex');
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');

    this.state.devices[deviceId] = {
      deviceId,
      deviceName: String(deviceName).slice(0, 64),
      tokenHash,
      pairedAt: new Date().toISOString(),
    };
    this.activeCode = null;
    await this.save();

    return {
      deviceId,
      token,
      hostId: this.state.hostId,
      hostname: this.state.hostname,
    };
  }

  /**
   * Validates a bearer token and returns the associated device record or null.
   */
  verifyToken(token) {
    if (!token || typeof token !== 'string') return null;
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    for (const dev of Object.values(this.state.devices)) {
      if (dev.tokenHash === tokenHash) {
        return dev;
      }
    }
    return null;
  }
}
