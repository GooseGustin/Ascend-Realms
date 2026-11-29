export * from "./api.js";
export * from "./config.js";
export * from "./database.js";
export * from "./lock.js";
export * from "./server.js";
export * from "./vault.js";
export * from "./vault-path.js";

if (import.meta.main) {
  const { startService } = await import("./server.js");
  const { getEnvironment } = await import("./config.js");

  const service = await startService({ environment: getEnvironment() });
  console.log(`Ascend Service listening on http://127.0.0.1:${service.server.port}`);

  const shutdown = async () => {
    await service.stop();
    process.exit(0);
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}
