import { createConfig } from "./config.js";
import { startRouter } from "./app.js";

const config = createConfig();
const instance = await startRouter({ config, port: config.port });
console.log(`router-mini listening on ${instance.url}`);
console.log(`data dir: ${config.dataDir}`);
console.log("dashboard: " + instance.url + "/dashboard");

const shutdown = async () => {
  await instance.close();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
