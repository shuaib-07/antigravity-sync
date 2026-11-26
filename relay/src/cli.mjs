#!/usr/bin/env node
import { createRelayServer } from './server.mjs';

const port = Number(process.env.PORT || process.env.AGY_RELAY_PORT || 47830);
const host = process.env.HOST || '0.0.0.0';

const relay = createRelayServer();
await new Promise((resolve) => relay.server.listen(port, host, resolve));

console.log('====================================================');
console.log('  Antigravity Sync Cloud Relay');
console.log('====================================================');
console.log(`Listening: http://${host}:${port}`);
console.log('Endpoints: /api/hosts/register, /api/hosts, /ws/relay');

process.on('SIGINT', async () => {
  await relay.close();
  process.exit(0);
});
