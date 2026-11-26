#!/usr/bin/env node
import os from 'node:os';
import { createCompanionServer } from './server.mjs';

function getLanAddresses() {
  const ifaces = os.networkInterfaces();
  const addrs = [];
  for (const list of Object.values(ifaces)) {
    for (const info of list || []) {
      if (info.family === 'IPv4' && !info.internal) {
        addrs.push(info.address);
      }
    }
  }
  return addrs.length > 0 ? addrs : ['127.0.0.1'];
}

const port = Number(process.env.AGY_SYNC_PORT || 47820);
const host = process.env.AGY_SYNC_HOST || '0.0.0.0';
const lanIps = getLanAddresses();
const relayUrl = process.env.AGY_RELAY_URL || '';
const googleIdToken = process.env.AGY_GOOGLE_ID_TOKEN || '';

const companion = await createCompanionServer({
  relayUrl,
  googleIdToken,
  lanUrl: `http://${lanIps[0]}:${port}`,
});
const { code } = companion.pairing.issuePairingCode();

await new Promise((resolve) => {
  companion.server.listen(port, host, resolve);
});
console.log('====================================================');
console.log('  Antigravity Desktop Sync Companion');
console.log('====================================================');
console.log(`Host:         ${companion.pairing.state.hostname}`);
console.log(`Connect URL:  http://${lanIps[0]}:${port}  (enter this on your phone)`);
console.log(`LAN IPs:      ${lanIps.join(', ')}`);
console.log(`Pairing Code: ${code}  (valid for 10 minutes)`);
console.log(`Pair URI:     ${companion.pairing.buildPairingUri(lanIps[0], port)}`);
if (relayUrl) {
  console.log(`Cloud Relay:  ${relayUrl}`);
}
console.log('----------------------------------------------------');
console.log('Press Ctrl+C to stop.');

process.on('SIGINT', async () => {
  await companion.close();
  process.exit(0);
});
