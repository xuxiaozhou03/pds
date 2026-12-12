import { serve } from "@hono/node-server";
import { Hono } from "hono";

const app = new Hono();

app.get("/api/health", (c) => {
  return c.json({
    status: "ok",
    service: "pds-server",
    timestamp: new Date().toISOString(),
  });
});

const port = Number(process.env.PDS_PORT ?? 4310);
const hostname = "127.0.0.1";

serve({ fetch: app.fetch, port, hostname }, (info) => {
  console.info(`PDS server listening at http://${hostname}:${info.port}`);
});