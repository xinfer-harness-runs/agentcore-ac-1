import { createGameServer } from './server.js';
import { Db } from './db.js';

const port = Number(process.env.PORT || 3000);
const db = process.env.DATABASE_URL ? new Db(process.env.DATABASE_URL) : undefined;
const server = createGameServer({
  port,
  testMode: process.env.TEST_MODE === '1',
  buildLabel: process.env.BUILD_LABEL ?? '',
  db,
});

await server.listen();
console.log(`Guandan server listening on port ${server.port}${server.testMode ? ' (test mode)' : ''}`);

function shutdown(): void {
  void server
    .shutdown()
    .then(() => db?.close())
    .then(() => process.exit(0));
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);