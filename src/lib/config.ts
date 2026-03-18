import process from "node:process";

export interface ServerConfig {
  host: string;
  port: number;
  cursorCommand: string;
  cursorArgs: string[];
  authMethodId: string;
  workspaceCwd: string;
  sessionDelayMs?: number;
}

function parseArgs(value: string | undefined, fallback: string[]): string[] {
  if (!value) {
    return fallback;
  }

  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return fallback;
  }

  if (trimmed.startsWith("[")) {
    const parsed = JSON.parse(trimmed);
    if (!Array.isArray(parsed) || !parsed.every((item) => typeof item === "string")) {
      throw new Error("CURSOR_ACP_ARGS_JSON must be a JSON string array");
    }
    return parsed;
  }

  return trimmed.split(/\s+/).filter(Boolean);
}

export function getServerConfig(): ServerConfig {
  const host = process.env.HOST ?? "0.0.0.0";
  const port = Number.parseInt(process.env.PORT ?? "8787", 10);
  const sessionDelayMsRaw = process.env.CURSOR_SESSION_DELAY_MS;

  if (Number.isNaN(port)) {
    throw new Error("PORT must be a valid integer");
  }

  return {
    host,
    port,
    cursorCommand: process.env.CURSOR_ACP_COMMAND ?? "agent",
    cursorArgs: parseArgs(process.env.CURSOR_ACP_ARGS, ["acp"]),
    authMethodId: process.env.CURSOR_AUTH_METHOD_ID ?? "cursor_login",
    workspaceCwd: process.env.ACP_WORKSPACE_CWD ?? process.cwd(),
    sessionDelayMs: sessionDelayMsRaw
      ? Number.parseInt(sessionDelayMsRaw, 10)
      : undefined,
  };
}
