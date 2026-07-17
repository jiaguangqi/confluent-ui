import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { ConfluentAdapter } from "./adapters/confluent.js";
import { loadConfig, redactDatabaseUrl } from "./config.js";
import { readMigrationFiles, runMigrations } from "./db/migrate.js";
import { createPool, verifyDatabase } from "./db/pool.js";
import { createOperationRepository } from "./modules/operations/repository.js";
import { createOperationWorker } from "./modules/operations/worker.js";

const config = loadConfig({
  ...process.env,
  SESSION_SECRET:process.env.SESSION_SECRET || process.env.CONFLUENT_UI_SESSION_SECRET,
  CONFLUENT_USER:process.env.CONFLUENT_USER || process.env.CONFLUENT_HTTP_USER,
  CONFLUENT_PASSPHRASE:process.env.CONFLUENT_PASSPHRASE || process.env.CONFLUENT_HTTP_PASSWORD
});
const pool = createPool(config.databaseUrl);
const migrationDirectory = pathToFileURL(`${path.resolve(process.cwd(),"backend/migrations")}${path.sep}`);
await runMigrations(pool,await readMigrationFiles(migrationDirectory));
const database = await verifyDatabase(pool);
const confluent = new ConfluentAdapter(config.confluentBinDir,{ user:config.confluentUser,passphrase:config.confluentPassphrase });
const worker = createOperationWorker({
  repository:createOperationRepository(pool),confluent,
  workerId:`${os.hostname()}-${process.pid}`,leaseMs:config.workerLeaseMs,commandTimeoutMs:config.workerCommandTimeoutMs,
  acceptancePollMs:config.workerAcceptancePollMs
});

let stopping = false;
const stop = () => { stopping = true; };
process.once("SIGTERM",stop);
process.once("SIGINT",stop);
console.log(JSON.stringify({ event:"worker.started",workerId:worker.workerId,database:{ ...database,url:redactDatabaseUrl(config.databaseUrl) } }));

while (!stopping) {
  let worked = false;
  try {
    worked = await worker.dispatchOne();
    worked = await worker.inspectAcceptanceOne() || worked;
  } catch (error) {
    console.error(JSON.stringify({ event:"worker.tick.failed",workerId:worker.workerId,message:error instanceof Error ? error.message : "Worker 执行失败" }));
  }
  if (!worked) await new Promise((resolve) => setTimeout(resolve,config.workerPollIntervalMs || 2_000));
}

await pool.end();
console.log(JSON.stringify({ event:"worker.stopped",workerId:worker.workerId }));
