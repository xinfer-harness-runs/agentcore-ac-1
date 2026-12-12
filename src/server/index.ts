import { createGameServer } from './server.js';

const port = Number(process.env.PORT || 3000);
const server = createGameServer({
  port,
  testMode: process.env.TEST_MODE === '1',
  buildLabel: process.env.BUILD_LABEL ?? '',
});

await server.listen();
console.log(`Guandan server listening on port ${server.port}${server.testMode ? ' (test mode)' : ''}`);

function shutdown(): void {
  void server.close().then(() => process.exit(0));
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);