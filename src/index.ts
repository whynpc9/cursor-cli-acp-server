import { serve } from "@hono/node-server";
import { getServerConfig } from "./lib/config.js";
import { CursorACPService } from "./lib/cursor-acp.js";
import { createApp } from "./lib/routes.js";

const config = getServerConfig();
const service = new CursorACPService(config);
const app = createApp(service);

const server = serve(
  {
    fetch: app.fetch,
    hostname: config.host,
    port: config.port,
  },
  (info) => {
    console.log(
      `cursor-cli-acp-server listening on http://${info.address}:${info.port}`,
    );
  },
);

const shutdown = () => {
  service.cleanupAll();
  server.close();
};

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
