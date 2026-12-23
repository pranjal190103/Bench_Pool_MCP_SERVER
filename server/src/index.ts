import { createApp } from "./app.js";
import { config } from "./config.js";
import { startBenchRefresh } from "./db/bench.js";

const app = createApp();

app.listen(config.port, config.host, () => {
  console.log(`VE MCP server on http://${config.host}:${config.port}/mcp (enquiries: ${config.enquirySink} sink${config.email.enabled ? `, emailed to ${config.email.to.join(", ")}` : ", not emailed"}, data: ${config.dataDir})`);
});

if (config.bench.key) startBenchRefresh();
