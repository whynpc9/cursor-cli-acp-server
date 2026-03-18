import type { NewSessionResponse } from "@mcpc-tech/acp-ai-provider";
import { createACPProvider, type ACPProvider } from "@mcpc-tech/acp-ai-provider";
import { generateText, streamText, type ModelMessage } from "ai";
import { getServerConfig, type ServerConfig } from "./config.js";
import { HttpError } from "./errors.js";

export interface CursorRunOptions {
  modelId?: string;
  modeId?: string;
  system?: string;
  messages?: ModelMessage[];
  prompt?: string;
  maxOutputTokens?: number;
  temperature?: number;
  topP?: number;
  stopSequences?: string[];
  abortSignal?: AbortSignal;
  sessionId?: string;
  persistSession?: boolean;
}

export interface CursorRunResult {
  text: string;
  finishReason: string;
  sessionId?: string;
  modelId: string;
}

interface SessionEntry {
  provider: ACPProvider;
  session: NewSessionResponse;
  createdAt: number;
  lastUsedAt: number;
}

interface PreparedProvider {
  provider: ACPProvider;
  session: NewSessionResponse;
  persisted: boolean;
  cleanup: () => void;
}

function buildPromptInput(options: CursorRunOptions):
  | { prompt: string; messages?: never }
  | { messages: ModelMessage[]; prompt?: never } {
  if (options.messages) {
    return {
      messages: options.messages,
    };
  }

  return {
    prompt: options.prompt ?? "",
  };
}

export class CursorACPService {
  private readonly config: ServerConfig;
  private readonly sessions = new Map<string, SessionEntry>();
  private modelsCache:
    | {
        expiresAt: number;
        session: NewSessionResponse;
      }
    | undefined;

  constructor(config = getServerConfig()) {
    this.config = config;
  }

  async listModels(forceRefresh = false): Promise<NewSessionResponse> {
    const now = Date.now();
    if (!forceRefresh && this.modelsCache && this.modelsCache.expiresAt > now) {
      return this.modelsCache.session;
    }

    const provider = this.createProvider();
    try {
      const session = await provider.initSession();
      this.modelsCache = {
        session,
        expiresAt: now + 60_000,
      };
      return session;
    } finally {
      provider.cleanup();
    }
  }

  listSessions(): Array<{
    sessionId: string;
    createdAt: number;
    lastUsedAt: number;
    modes: NewSessionResponse["modes"];
    models: NewSessionResponse["models"];
  }> {
    return [...this.sessions.entries()].map(([sessionId, entry]) => ({
      sessionId,
      createdAt: entry.createdAt,
      lastUsedAt: entry.lastUsedAt,
      modes: entry.session.modes,
      models: entry.session.models,
    }));
  }

  async createSession(options: {
    modelId?: string;
    modeId?: string;
  } = {}): Promise<{
    sessionId: string;
    session: NewSessionResponse;
  }> {
    const prepared = await this.prepareProvider({
      sessionId: undefined,
      persistSession: true,
    });

    try {
      const modelId = options.modelId ?? prepared.session.models?.currentModelId;
      const modeId = options.modeId ?? prepared.session.modes?.currentModeId;

      if (modelId || modeId) {
        prepared.provider.languageModel(modelId, modeId);
      }

      const sessionId = prepared.session.sessionId;
      return {
        sessionId,
        session: prepared.session,
      };
    } catch (error) {
      if (!prepared.persisted) {
        prepared.cleanup();
      }
      throw error;
    }
  }

  getSession(sessionId: string): SessionEntry | undefined {
    return this.sessions.get(sessionId);
  }

  deleteSession(sessionId: string): boolean {
    const entry = this.sessions.get(sessionId);
    if (!entry) {
      return false;
    }

    entry.provider.cleanup();
    this.sessions.delete(sessionId);
    return true;
  }

  async generate(options: CursorRunOptions): Promise<CursorRunResult> {
    const prepared = await this.prepareProvider(options);
    const tools = prepared.provider.tools as Parameters<typeof generateText>[0]["tools"];
    const promptInput = buildPromptInput(options);

    try {
      const result = await generateText({
        model: prepared.provider.languageModel(
          options.modelId,
          options.modeId,
        ),
        system: options.system,
        ...promptInput,
        maxOutputTokens: options.maxOutputTokens,
        temperature: options.temperature,
        topP: options.topP,
        stopSequences: options.stopSequences,
        abortSignal: options.abortSignal,
        maxRetries: 0,
        tools,
      });

      return {
        text: result.text,
        finishReason: result.finishReason,
        sessionId: prepared.persisted ? prepared.session.sessionId : undefined,
        modelId:
          options.modelId ??
          prepared.session.models?.currentModelId ??
          "default[]",
      };
    } finally {
      if (!prepared.persisted) {
        prepared.cleanup();
      }
    }
  }

  async stream(options: CursorRunOptions): Promise<{
    textStream: AsyncIterable<string>;
    sessionId?: string;
    modelId: string;
    cleanup: () => void;
  }> {
    const prepared = await this.prepareProvider(options);
    const tools = prepared.provider.tools as Parameters<typeof streamText>[0]["tools"];
    const promptInput = buildPromptInput(options);

    try {
      const result = streamText({
        model: prepared.provider.languageModel(
          options.modelId,
          options.modeId,
        ),
        system: options.system,
        ...promptInput,
        maxOutputTokens: options.maxOutputTokens,
        temperature: options.temperature,
        topP: options.topP,
        stopSequences: options.stopSequences,
        abortSignal: options.abortSignal,
        maxRetries: 0,
        tools,
      });

      return {
        textStream: result.textStream,
        sessionId: prepared.persisted ? prepared.session.sessionId : undefined,
        modelId:
          options.modelId ??
          prepared.session.models?.currentModelId ??
          "default[]",
        cleanup: () => {
          if (!prepared.persisted) {
            prepared.cleanup();
          }
        },
      };
    } catch (error) {
      if (!prepared.persisted) {
        prepared.cleanup();
      }
      throw error;
    }
  }

  cleanupAll(): void {
    for (const [sessionId, entry] of this.sessions.entries()) {
      entry.provider.cleanup();
      this.sessions.delete(sessionId);
    }
  }

  private createProvider(existingSessionId?: string, persistSession = false): ACPProvider {
    return createACPProvider({
      command: this.config.cursorCommand,
      args: this.config.cursorArgs,
      authMethodId: this.config.authMethodId,
      session: {
        cwd: this.config.workspaceCwd,
        mcpServers: [],
      },
      existingSessionId,
      persistSession,
      sessionDelayMs: this.config.sessionDelayMs,
    });
  }

  private async prepareProvider(options: CursorRunOptions): Promise<PreparedProvider> {
    const wantsPersistent = Boolean(options.persistSession || options.sessionId);
    if (!wantsPersistent) {
      const provider = this.createProvider(undefined, false);
      const session = await provider.initSession();
      return {
        provider,
        session,
        persisted: false,
        cleanup: () => provider.cleanup(),
      };
    }

    if (options.sessionId) {
      const existing = this.sessions.get(options.sessionId);
      if (existing) {
        existing.lastUsedAt = Date.now();
        return {
          provider: existing.provider,
          session: existing.session,
          persisted: true,
          cleanup: () => undefined,
        };
      }

      const restoredProvider = this.createProvider(options.sessionId, true);
      const restoredSession = await restoredProvider.initSession();
      this.sessions.set(restoredSession.sessionId, {
        provider: restoredProvider,
        session: restoredSession,
        createdAt: Date.now(),
        lastUsedAt: Date.now(),
      });
      return {
        provider: restoredProvider,
        session: restoredSession,
        persisted: true,
        cleanup: () => undefined,
      };
    }

    const provider = this.createProvider(undefined, true);
    const session = await provider.initSession();
    this.sessions.set(session.sessionId, {
      provider,
      session,
      createdAt: Date.now(),
      lastUsedAt: Date.now(),
    });

    return {
      provider,
      session,
      persisted: true,
      cleanup: () => undefined,
    };
  }
}

export function ensureStringArray(input: unknown, fieldName: string): string[] | undefined {
  if (input == null) {
    return undefined;
  }

  if (Array.isArray(input) && input.every((item) => typeof item === "string")) {
    return input;
  }

  if (typeof input === "string") {
    return [input];
  }

  throw new HttpError(400, "invalid_request_error", `${fieldName} must be a string or string array`);
}
