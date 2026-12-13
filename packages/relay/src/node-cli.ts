import { createNodeRelayServer } from "./node-server.js";

function readInteger(name: string, min: number, max: number): number | undefined {
  const raw = process.env[name];
  if (raw === undefined) return undefined;
  const value = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}`);
  }
  return value;
}

const relay = createNodeRelayServer({
  host: process.env.PASEO_RELAY_HOST,
  port: readInteger("PASEO_RELAY_PORT", 0, 65_535),
  maxPayloadBytes: readInteger("PASEO_RELAY_MAX_PAYLOAD_BYTES", 1, Number.MAX_SAFE_INTEGER),
});

await relay.listen();
const address = relay.address();
if (!address || typeof address === "string") throw new Error("Relay TCP address is unavailable");
const host = address.family === "IPv6" ? `[${address.address}]` : address.address;
console.log(`Paseo relay listening on http://${host}:${address.port}`);

function shutdown(): void {
  relay.close().catch((error) => {
    console.error("Relay shutdown failed:", error);
    process.exitCode = 1;
  });
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
