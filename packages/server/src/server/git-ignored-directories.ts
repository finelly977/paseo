import { resolve } from "node:path";
import { runGitCommand, type RunGitCommand } from "../utils/run-git-command.js";
import { READ_ONLY_GIT_ENV } from "./checkout-git-utils.js";

export async function resolveGitIgnoredDirectories(
  cwd: string,
  run: RunGitCommand = runGitCommand,
): Promise<string[]> {
  const { stdout, truncated } = await run(
    ["ls-files", "-o", "-i", "--directory", "--exclude-standard", "-z"],
    { cwd, env: READ_ONLY_GIT_ENV, timeout: 5_000 },
  );
  if (truncated) throw new Error("Git ignored directory output was truncated");
  return stdout
    .split("\0")
    .filter((entry) => entry.endsWith("/"))
    .map((entry) => resolve(cwd, entry));
}
