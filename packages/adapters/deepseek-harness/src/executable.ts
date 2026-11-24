import { spawnSync, type ChildProcess } from "node:child_process";
import { readFileSync, readlinkSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import {
  environmentValue,
  installationVersion,
  isExecutableFile,
  resolveHarnessExecutable,
  targetPath,
  VERSION_MANAGER_ROOTS,
  withNodeRuntimeOnPath,
  type HarnessDiscoverySpec,
} from "@codexhost/harness-discovery";

const deepSeekDiscovery = {
  id: "deepseek-harness",
  command: "dsh",
  installRoots: {
    windows: ["${APPDATA}/npm", VERSION_MANAGER_ROOTS],
    posix: [
      "~/.local/bin",
      "~/.npm-global/bin",
      VERSION_MANAGER_ROOTS,
      "/opt/homebrew/bin",
      "/usr/local/bin",
    ],
  },
} satisfies HarnessDiscoverySpec;

export interface DeepSeekCommandInvocation {
  command: string;
  arguments: string[];
  kind: "configured" | "dsh" | "npx";
}

export function deepSeekNpxVersionFile(environment: NodeJS.ProcessEnv): string {
  const dataDirectory =
    environment.CODEXHOST_DATA_DIR ??
    path.join(environment.HOME ?? environment.USERPROFILE ?? homedir(), ".codexhost");
  return path.join(dataDirectory, "deepseek-npx-version");
}

function deepSeekNpxSpecifier(environment: NodeJS.ProcessEnv): string {
  try {
    const version = installationVersion(readFileSync(deepSeekNpxVersionFile(environment), "utf8"));
    return `@deepseek-ai/dsh@${version}`;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return "@deepseek-ai/dsh";
  }
}

export function resolveDeepSeekCommand(
  configured: string | undefined,
  environment: NodeJS.ProcessEnv,
): DeepSeekCommandInvocation | null {
  const resolution = resolveHarnessExecutable(deepSeekDiscovery, {
    environment,
    ...(configured ? { command: configured } : {}),
  });
  if (resolution) {
    return {
      command: resolution.executable,
      arguments: [],
      kind: configured ? "configured" : "dsh",
    };
  }
  if (configured) return null;
  const npx = resolveHarnessExecutable(
    { id: deepSeekDiscovery.id, command: process.platform === "win32" ? "npx.cmd" : "npx" },
    { environment },
  )?.executable;
  return npx
    ? {
        command: npx,
        arguments: ["--offline", "--no-install", deepSeekNpxSpecifier(environment)],
        kind: "npx",
      }
    : null;
}

export function deepSeekCommandEnvironment(
  command: string,
  environment: NodeJS.ProcessEnv,
  platform = process.platform,
): NodeJS.ProcessEnv {
  const paths = targetPath(platform);
  const node = platform === "win32" ? "node.exe" : "node";
  const directory = paths.dirname(command);
  let linkedNode: string | undefined;
  if (platform !== "win32" && paths.isAbsolute(command)) {
    try {
      // An alias in a user bin directory can point to a different Node installation.
      const target = paths.resolve(directory, readlinkSync(command));
      linkedNode = paths.join(paths.dirname(target), node);
    } catch {
      // Regular executables have no symlink target.
    }
  }
  const runtime = [linkedNode, paths.join(directory, node)].find(
    (candidate) =>
      candidate && paths.isAbsolute(candidate) && isExecutableFile(candidate, platform),
  );
  return withNodeRuntimeOnPath(environment, runtime ?? process.execPath, platform);
}

export function deepSeekProcessInvocation(
  command: string,
  arguments_: string[],
  environment: NodeJS.ProcessEnv,
  platform = process.platform,
): {
  command: string;
  arguments: string[];
  windowsVerbatimArguments: boolean;
} {
  const extension = path.win32.extname(command).toLowerCase();
  if (platform !== "win32" || ![".cmd", ".bat"].includes(extension)) {
    return { command, arguments: arguments_, windowsVerbatimArguments: false };
  }
  const quote = (value: string): string => `"${value.replaceAll("%", "%%").replaceAll('"', '""')}"`;
  const commandLine = [command, ...arguments_].map(quote).join(" ");
  return {
    command: environmentValue(environment, "ComSpec") ?? "cmd.exe",
    arguments: ["/d", "/v:off", "/s", "/c", `"${commandLine}"`],
    windowsVerbatimArguments: true,
  };
}

export function resolveWindowsTaskkillPath(environment: NodeJS.ProcessEnv): string {
  const systemRoot =
    environmentValue(environment, "SystemRoot") ?? environmentValue(environment, "windir");
  if (!systemRoot || !/^[A-Za-z]:[\\/]/u.test(systemRoot)) {
    throw new Error("Windows SystemRoot is unavailable or invalid");
  }
  return path.win32.join(systemRoot, "System32", "taskkill.exe");
}

export function killDeepSeekProcessTree(
  child: ChildProcess,
  platform: NodeJS.Platform,
  timeoutMs: number,
): void {
  if (!child.pid) {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    return;
  }
  if (platform === "win32") {
    const result = spawnSync(
      resolveWindowsTaskkillPath(process.env),
      ["/pid", String(child.pid), "/t", "/f"],
      {
        stdio: "ignore",
        windowsHide: true,
        timeout: timeoutMs,
      },
    );
    if (result.error) throw result.error;
    if (result.signal) {
      throw new Error(`Windows taskkill terminated with signal ${result.signal}`);
    }
    if (result.status !== 0) {
      throw new Error(`Windows taskkill exited with status ${String(result.status)}`);
    }
    return;
  }
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch (error) {
    if (typeof error !== "object" || error === null || Reflect.get(error, "code") !== "ESRCH") {
      throw error;
    }
  }
}
