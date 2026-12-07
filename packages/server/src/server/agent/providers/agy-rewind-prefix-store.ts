import { randomUUID } from "node:crypto";
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { AgentTimelineItemPayloadSchema } from "@getpaseo/protocol/messages";
import { writeCompactJsonFileAtomic } from "../../atomic-file.js";
import { deduplicateToolItems } from "../tool-snapshot-dedup.js";
import type { AgentTimelineItem, AgentMetadata } from "../agent-sdk-types.js";

export const AgyPrefixRefSchema = z.uuid();
const AgyPrefixSchema = z.array(AgentTimelineItemPayloadSchema);

function prefixPath(dir: string, ref: string) {
  return join(dir, AgyPrefixRefSchema.parse(ref) + ".json");
}

export function parseAgyPrefix(value: unknown) {
  return deduplicateToolItems(AgyPrefixSchema.parse(value));
}

export async function writeAgyPrefix(dir: string, items: readonly AgentTimelineItem[]) {
  const ref = randomUUID();
  await writeCompactJsonFileAtomic(prefixPath(dir, ref), items);
  return ref;
}

export async function readAgyPrefix(dir: string, ref: string) {
  return parseAgyPrefix(JSON.parse(await readFile(prefixPath(dir, ref), "utf8")));
}

export async function removeAgyPrefix(dir: string, ref: string) {
  await rm(prefixPath(dir, ref), { force: true });
}

export function withoutAgyPrefix<T extends object>(metadata: T): T {
  const rest = { ...metadata };
  Reflect.deleteProperty(rest, "rewoundTimelinePrefix");
  Reflect.deleteProperty(rest, "rewoundTimelinePrefixRef");
  Reflect.deleteProperty(rest, "rewoundContext");
  return rest;
}

// COMPAT(agy-inline-rewind-prefix): added in v0.2.5 (2026-12-07), remove after 2027-06-07.
export async function migrateAgyPrefix(dir: string, metadata: AgentMetadata) {
  const items = parseAgyPrefix(metadata.rewoundTimelinePrefix);
  const ref = items.length > 0 ? await writeAgyPrefix(dir, items) : undefined;
  return {
    metadata: { ...withoutAgyPrefix(metadata), ...(ref ? { rewoundTimelinePrefixRef: ref } : {}) },
    ref,
  };
}
