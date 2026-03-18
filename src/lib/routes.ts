import { Hono } from "hono";
import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { CursorACPService, ensureStringArray } from "./cursor-acp.js";
import { HttpError, getErrorMessage } from "./errors.js";
import {
  anthropicMessageResponse,
  newOpenAICompletionId,
  newAnthropicId,
  newOpenAIId,
  newOpenAIMessageId,
  newOpenAIResponseId,
  openAICompletionChunk,
  openAICompletionResponse,
  openAIModelObject,
  openAIResponseDeletedObject,
  openAIResponseObject,
  openAiChatCompletionChunk,
  openAiChatCompletionResponse,
  sseData,
  sseEvent,
} from "./http-compat.js";
import {
  normalizeAnthropicMessages,
  normalizeOpenAICompletionPrompt,
  normalizeOpenAIMessages,
  normalizeOpenAIResponseInput,
  normalizeSystemPrompt,
  joinDefined,
} from "./message-utils.js";
import { OpenAIResponseStore, type OpenAIResponseInputItem } from "./openai-response-store.js";

const openAIChatRequestSchema = z.object({
  model: z.string().min(1),
  messages: z.array(z.unknown()).min(1),
  stream: z.boolean().optional().default(false),
  temperature: z.number().optional(),
  top_p: z.number().optional(),
  max_tokens: z.number().int().positive().optional(),
  max_completion_tokens: z.number().int().positive().optional(),
  stop: z.union([z.string(), z.array(z.string())]).optional(),
});

const openAICompletionRequestSchema = z.object({
  model: z.string().min(1),
  prompt: z.union([z.string(), z.array(z.string())]),
  stream: z.boolean().optional().default(false),
  temperature: z.number().optional(),
  top_p: z.number().optional(),
  max_tokens: z.number().int().positive().optional(),
  stop: z.union([z.string(), z.array(z.string())]).optional(),
});

const openAIResponsesRequestSchema = z.object({
  model: z.string().min(1),
  input: z.union([z.string(), z.array(z.unknown())]).optional(),
  instructions: z.string().optional(),
  stream: z.boolean().optional().default(false),
  previous_response_id: z.string().optional(),
  temperature: z.number().optional(),
  top_p: z.number().optional(),
  max_output_tokens: z.number().int().positive().optional(),
});

const anthropicMessagesRequestSchema = z.object({
  model: z.string().min(1),
  messages: z.array(z.unknown()).min(1),
  system: z.unknown().optional(),
  stream: z.boolean().optional().default(false),
  temperature: z.number().optional(),
  top_p: z.number().optional(),
  max_tokens: z.number().int().positive().optional(),
  stop_sequences: z.array(z.string()).optional(),
});

const sessionCreateRequestSchema = z.object({
  modelId: z.string().optional(),
  modeId: z.string().optional(),
});

function applySessionHeaders(c: Context, sessionId?: string): void {
  if (sessionId) {
    c.header("x-cursor-session-id", sessionId);
  }
}

function getSessionPreferences(c: Context): {
  sessionId?: string;
  persistSession: boolean;
  modeId?: string;
} {
  const sessionId = c.req.header("x-cursor-session-id") ?? undefined;
  const persistHeader = c.req.header("x-cursor-persist-session");
  const modeId = c.req.header("x-cursor-mode") ?? undefined;

  return {
    sessionId,
    persistSession: persistHeader === "true" || persistHeader === "1",
    modeId,
  };
}

function normalizeFinishReason(reason: string | undefined): string {
  return reason ?? "stop";
}

function normalizeAnthropicStopReason(reason: string | undefined): string {
  if (!reason || reason === "stop") {
    return "end_turn";
  }

  if (reason === "length") {
    return "max_tokens";
  }

  return reason;
}

function jsonErrorResponse(status: number, payload: Record<string, unknown>): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
    },
  });
}

function normalizeOpenAIResponseInputItems(
  items: Array<{ role: "user" | "assistant" | "system" | "developer"; text: string }>,
): OpenAIResponseInputItem[] {
  return items.map((item) => ({
    id: newOpenAIMessageId(),
    type: "message",
    role: item.role,
    content: [
      {
        type: "input_text",
        text: item.text,
        annotations: [],
      },
    ],
  }));
}

function unsupportedEndpoint(message: string): never {
  throw new HttpError(501, "unsupported_endpoint", message);
}

export function createApp(service: CursorACPService): Hono {
  const app = new Hono();
  const openAIResponses = new OpenAIResponseStore();

  app.get("/", (c) => {
    return c.json({
      name: "cursor-cli-acp-server",
      endpoints: [
        "/health",
        "/v1/models",
        "/v1/models/:model",
        "/v1/chat/completions",
        "/v1/completions",
        "/v1/responses",
        "/v1/messages",
        "/acp/sessions",
      ],
    });
  });

  app.get("/health", (c) => c.json({ ok: true }));

  app.get("/v1/models", async (c) => {
    const session = await service.listModels();
    const created = Math.floor(Date.now() / 1000);

    return c.json({
      object: "list",
      data: (session.models?.availableModels ?? []).map((model) =>
        openAIModelObject({
          id: model.modelId,
          created,
          displayName: model.name,
        }),
      ),
      default_model: session.models?.currentModelId,
      modes: session.modes?.availableModes ?? [],
    });
  });

  app.get("/v1/models/:model", async (c) => {
    const session = await service.listModels();
    const created = Math.floor(Date.now() / 1000);
    const modelId = decodeURIComponent(c.req.param("model"));
    const found = (session.models?.availableModels ?? []).find((model) => model.modelId === modelId);

    if (!found) {
      throw new HttpError(404, "not_found", `Model not found: ${modelId}`);
    }

    return c.json(
      openAIModelObject({
        id: found.modelId,
        created,
        displayName: found.name,
      }),
    );
  });

  app.get("/acp/sessions", (c) => {
    return c.json({
      data: service.listSessions(),
    });
  });

  app.post("/acp/sessions", async (c) => {
    const body = sessionCreateRequestSchema.parse(await c.req.json());
    const created = await service.createSession(body);
    applySessionHeaders(c, created.sessionId);

    return c.json({
      session_id: created.sessionId,
      session: created.session,
    });
  });

  app.get("/acp/sessions/:sessionId", (c) => {
    const sessionId = c.req.param("sessionId");
    const session = service.getSession(sessionId);
    if (!session) {
      throw new HttpError(404, "not_found", `Session not found: ${sessionId}`);
    }

    return c.json({
      session_id: sessionId,
      created_at: session.createdAt,
      last_used_at: session.lastUsedAt,
      session: session.session,
    });
  });

  app.delete("/acp/sessions/:sessionId", (c) => {
    const sessionId = c.req.param("sessionId");
    const deleted = service.deleteSession(sessionId);
    if (!deleted) {
      throw new HttpError(404, "not_found", `Session not found: ${sessionId}`);
    }

    return c.json({ deleted: true, session_id: sessionId });
  });

  app.post("/v1/chat/completions", async (c) => {
    const body = openAIChatRequestSchema.parse(await c.req.json());
    const { system, messages } = normalizeOpenAIMessages(body.messages);
    const sessionPref = getSessionPreferences(c);
    const maxOutputTokens = body.max_completion_tokens ?? body.max_tokens;
    const stopSequences = ensureStringArray(body.stop, "stop");

    if (!body.stream) {
      const result = await service.generate({
        modelId: body.model,
        modeId: sessionPref.modeId,
        system,
        messages,
        maxOutputTokens,
        temperature: body.temperature,
        topP: body.top_p,
        stopSequences,
        sessionId: sessionPref.sessionId,
        persistSession: sessionPref.persistSession,
        abortSignal: c.req.raw.signal,
      });

      applySessionHeaders(c, result.sessionId);
      return c.json(
        openAiChatCompletionResponse({
          id: newOpenAIId(),
          model: result.modelId,
          created: Math.floor(Date.now() / 1000),
          content: result.text,
          finishReason: normalizeFinishReason(result.finishReason),
        }),
      );
    }

    const result = await service.stream({
      modelId: body.model,
      modeId: sessionPref.modeId,
      system,
      messages,
      maxOutputTokens,
      temperature: body.temperature,
      topP: body.top_p,
      stopSequences,
      sessionId: sessionPref.sessionId,
      persistSession: sessionPref.persistSession,
      abortSignal: c.req.raw.signal,
    });

    const stream = new ReadableStream<Uint8Array>({
      start: async (controller) => {
        const encoder = new TextEncoder();

        try {
          const id = newOpenAIId();
          const created = Math.floor(Date.now() / 1000);

          controller.enqueue(
            encoder.encode(
              sseData(
                openAiChatCompletionChunk({
                  id,
                  model: result.modelId,
                  created,
                  includeRole: true,
                }),
              ),
            ),
          );

          if (result.sessionId) {
            controller.enqueue(
              encoder.encode(`: x-cursor-session-id=${result.sessionId}\n\n`),
            );
          }

          for await (const chunk of result.textStream) {
            controller.enqueue(
              encoder.encode(
                sseData(
                  openAiChatCompletionChunk({
                    id,
                    model: result.modelId,
                    created,
                    content: chunk,
                  }),
                ),
              ),
            );
          }

          controller.enqueue(
            encoder.encode(
              sseData(
                openAiChatCompletionChunk({
                  id,
                  model: result.modelId,
                  created,
                  finishReason: "stop",
                }),
              ),
            ),
          );
          controller.enqueue(encoder.encode("data: [DONE]\n\n"));
          controller.close();
        } catch (error) {
          const payload = {
            error: {
              message: getErrorMessage(error),
              type: "server_error",
              code: error instanceof HttpError ? error.code : "internal_error",
            },
          };
          controller.enqueue(encoder.encode(sseData(payload)));
          controller.enqueue(encoder.encode("data: [DONE]\n\n"));
          controller.close();
        } finally {
          result.cleanup();
        }
      },
    });

    return new Response(stream, {
      headers: {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache, no-transform",
        connection: "keep-alive",
      },
    });
  });

  app.post("/v1/completions", async (c) => {
    const body = openAICompletionRequestSchema.parse(await c.req.json());
    const sessionPref = getSessionPreferences(c);
    const prompt = normalizeOpenAICompletionPrompt(body.prompt);
    const stopSequences = ensureStringArray(body.stop, "stop");
    const messages = [
      {
        role: "user" as const,
        content: prompt,
      },
    ];

    if (!body.stream) {
      const result = await service.generate({
        modelId: body.model,
        modeId: sessionPref.modeId,
        messages,
        maxOutputTokens: body.max_tokens,
        temperature: body.temperature,
        topP: body.top_p,
        stopSequences,
        sessionId: sessionPref.sessionId,
        persistSession: sessionPref.persistSession,
        abortSignal: c.req.raw.signal,
      });

      applySessionHeaders(c, result.sessionId);
      return c.json(
        openAICompletionResponse({
          id: newOpenAICompletionId(),
          model: result.modelId,
          created: Math.floor(Date.now() / 1000),
          text: result.text,
          finishReason: normalizeFinishReason(result.finishReason),
        }),
      );
    }

    const result = await service.stream({
      modelId: body.model,
      modeId: sessionPref.modeId,
      messages,
      maxOutputTokens: body.max_tokens,
      temperature: body.temperature,
      topP: body.top_p,
      stopSequences,
      sessionId: sessionPref.sessionId,
      persistSession: sessionPref.persistSession,
      abortSignal: c.req.raw.signal,
    });

    const stream = new ReadableStream<Uint8Array>({
      start: async (controller) => {
        const encoder = new TextEncoder();

        try {
          const id = newOpenAICompletionId();
          const created = Math.floor(Date.now() / 1000);

          if (result.sessionId) {
            controller.enqueue(
              encoder.encode(`: x-cursor-session-id=${result.sessionId}\n\n`),
            );
          }

          for await (const chunk of result.textStream) {
            controller.enqueue(
              encoder.encode(
                sseData(
                  openAICompletionChunk({
                    id,
                    model: result.modelId,
                    created,
                    text: chunk,
                  }),
                ),
              ),
            );
          }

          controller.enqueue(
            encoder.encode(
              sseData(
                openAICompletionChunk({
                  id,
                  model: result.modelId,
                  created,
                  finishReason: "stop",
                }),
              ),
            ),
          );
          controller.enqueue(encoder.encode("data: [DONE]\n\n"));
          controller.close();
        } catch (error) {
          controller.enqueue(
            encoder.encode(
              sseData({
                error: {
                  message: getErrorMessage(error),
                  type: "server_error",
                  code: error instanceof HttpError ? error.code : "internal_error",
                },
              }),
            ),
          );
          controller.enqueue(encoder.encode("data: [DONE]\n\n"));
          controller.close();
        } finally {
          result.cleanup();
        }
      },
    });

    return new Response(stream, {
      headers: {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache, no-transform",
        connection: "keep-alive",
      },
    });
  });

  app.post("/v1/responses", async (c) => {
    const body = openAIResponsesRequestSchema.parse(await c.req.json());
    const sessionPref = getSessionPreferences(c);
    const previous = body.previous_response_id
      ? openAIResponses.get(body.previous_response_id)
      : undefined;

    if (body.previous_response_id && !previous) {
      throw new HttpError(
        404,
        "not_found",
        `previous_response_id not found: ${body.previous_response_id}`,
      );
    }

    const normalizedInput = body.input
      ? normalizeOpenAIResponseInput(body.input)
      : {
          system: undefined,
          messages: [] as ReturnType<typeof normalizeOpenAIResponseInput>["messages"],
          inputItems: [] as ReturnType<typeof normalizeOpenAIResponseInput>["inputItems"],
        };

    const mergedInstructions = joinDefined([
      previous?.instructions,
      body.instructions,
      normalizedInput.system,
    ]);
    const effectiveSessionId = sessionPref.sessionId ?? previous?.sessionId;
    const messages =
      previous && !effectiveSessionId
        ? [...previous.conversationMessages, ...normalizedInput.messages]
        : normalizedInput.messages;
    const inputItems = [
      ...(previous?.inputItems ?? []),
      ...normalizeOpenAIResponseInputItems(normalizedInput.inputItems),
    ];

    if (!body.stream) {
      const result = await service.generate({
        modelId: body.model,
        modeId: sessionPref.modeId,
        system: mergedInstructions,
        messages,
        maxOutputTokens: body.max_output_tokens,
        temperature: body.temperature,
        topP: body.top_p,
        sessionId: effectiveSessionId,
        persistSession: true,
        abortSignal: c.req.raw.signal,
      });

      const responseId = newOpenAIResponseId();
      const outputMessageId = newOpenAIMessageId();
      const createdAt = Math.floor(Date.now() / 1000);

      openAIResponses.set({
        id: responseId,
        createdAt,
        model: result.modelId,
        instructions: mergedInstructions,
        inputItems,
        outputText: result.text,
        outputMessageId,
        sessionId: result.sessionId ?? effectiveSessionId,
        finishReason: normalizeFinishReason(result.finishReason),
        conversationMessages: [
          ...messages,
          {
            role: "assistant",
            content: result.text,
          },
        ],
      });

      applySessionHeaders(c, result.sessionId ?? effectiveSessionId);
      return c.json(
        openAIResponseObject({
          id: responseId,
          createdAt,
          model: result.modelId,
          outputText: result.text,
          outputMessageId,
          instructions: mergedInstructions,
        }),
      );
    }

    const result = await service.stream({
      modelId: body.model,
      modeId: sessionPref.modeId,
      system: mergedInstructions,
      messages,
      maxOutputTokens: body.max_output_tokens,
      temperature: body.temperature,
      topP: body.top_p,
      sessionId: effectiveSessionId,
      persistSession: true,
      abortSignal: c.req.raw.signal,
    });

    const stream = new ReadableStream<Uint8Array>({
      start: async (controller) => {
        const encoder = new TextEncoder();
        const responseId = newOpenAIResponseId();
        const outputMessageId = newOpenAIMessageId();
        const createdAt = Math.floor(Date.now() / 1000);
        let outputText = "";

        try {
          const responseBase = openAIResponseObject({
            id: responseId,
            createdAt,
            model: result.modelId,
            outputText: "",
            outputMessageId,
            instructions: mergedInstructions,
            status: "in_progress",
          });

          controller.enqueue(
            encoder.encode(
              sseEvent("response.created", {
                type: "response.created",
                response: responseBase,
              }),
            ),
          );

          if (result.sessionId ?? effectiveSessionId) {
            controller.enqueue(
              encoder.encode(
                `: x-cursor-session-id=${result.sessionId ?? effectiveSessionId}\n\n`,
              ),
            );
          }

          controller.enqueue(
            encoder.encode(
              sseEvent("response.output_item.added", {
                type: "response.output_item.added",
                output_index: 0,
                item: {
                  id: outputMessageId,
                  type: "message",
                  status: "in_progress",
                  role: "assistant",
                  content: [],
                },
              }),
            ),
          );

          for await (const chunk of result.textStream) {
            outputText += chunk;
            controller.enqueue(
              encoder.encode(
                sseEvent("response.output_text.delta", {
                  type: "response.output_text.delta",
                  item_id: outputMessageId,
                  output_index: 0,
                  content_index: 0,
                  delta: chunk,
                }),
              ),
            );
          }

          controller.enqueue(
            encoder.encode(
              sseEvent("response.output_text.done", {
                type: "response.output_text.done",
                item_id: outputMessageId,
                output_index: 0,
                content_index: 0,
                text: outputText,
              }),
            ),
          );
          controller.enqueue(
            encoder.encode(
              sseEvent("response.output_item.done", {
                type: "response.output_item.done",
                output_index: 0,
                item: {
                  id: outputMessageId,
                  type: "message",
                  status: "completed",
                  role: "assistant",
                  content: [
                    {
                      type: "output_text",
                      text: outputText,
                      annotations: [],
                    },
                  ],
                },
              }),
            ),
          );

          openAIResponses.set({
            id: responseId,
            createdAt,
            model: result.modelId,
            instructions: mergedInstructions,
            inputItems,
            outputText,
            outputMessageId,
            sessionId: result.sessionId ?? effectiveSessionId,
            finishReason: "stop",
            conversationMessages: [
              ...messages,
              {
                role: "assistant",
                content: outputText,
              },
            ],
          });

          controller.enqueue(
            encoder.encode(
              sseEvent("response.completed", {
                type: "response.completed",
                response: openAIResponseObject({
                  id: responseId,
                  createdAt,
                  model: result.modelId,
                  outputText,
                  outputMessageId,
                  instructions: mergedInstructions,
                  status: "completed",
                }),
              }),
            ),
          );
          controller.enqueue(encoder.encode("data: [DONE]\n\n"));
          controller.close();
        } catch (error) {
          controller.enqueue(
            encoder.encode(
              sseEvent("error", {
                type: "error",
                error: {
                  type: "server_error",
                  message: getErrorMessage(error),
                },
              }),
            ),
          );
          controller.enqueue(encoder.encode("data: [DONE]\n\n"));
          controller.close();
        } finally {
          result.cleanup();
        }
      },
    });

    return new Response(stream, {
      headers: {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache, no-transform",
        connection: "keep-alive",
      },
    });
  });

  app.get("/v1/responses/:responseId", (c) => {
    const responseId = c.req.param("responseId");
    const response = openAIResponses.get(responseId);
    if (!response) {
      throw new HttpError(404, "not_found", `Response not found: ${responseId}`);
    }

    return c.json(
      openAIResponseObject({
        id: response.id,
        createdAt: response.createdAt,
        model: response.model,
        outputText: response.outputText,
        outputMessageId: response.outputMessageId,
        instructions: response.instructions,
      }),
    );
  });

  app.delete("/v1/responses/:responseId", (c) => {
    const responseId = c.req.param("responseId");
    if (!openAIResponses.delete(responseId)) {
      throw new HttpError(404, "not_found", `Response not found: ${responseId}`);
    }

    return c.json(openAIResponseDeletedObject(responseId));
  });

  app.get("/v1/responses/:responseId/input_items", (c) => {
    const responseId = c.req.param("responseId");
    const list = openAIResponses.toInputItemsList(responseId);
    if (!list) {
      throw new HttpError(404, "not_found", `Response not found: ${responseId}`);
    }

    return c.json(list);
  });

  app.post("/v1/messages", async (c) => {
    const body = anthropicMessagesRequestSchema.parse(await c.req.json());
    const sessionPref = getSessionPreferences(c);
    const system = normalizeSystemPrompt(body.system);
    const messages = normalizeAnthropicMessages(body.messages);

    if (!body.stream) {
      const result = await service.generate({
        modelId: body.model,
        modeId: sessionPref.modeId,
        system,
        messages,
        maxOutputTokens: body.max_tokens,
        temperature: body.temperature,
        topP: body.top_p,
        stopSequences: body.stop_sequences,
        sessionId: sessionPref.sessionId,
        persistSession: sessionPref.persistSession,
        abortSignal: c.req.raw.signal,
      });

      applySessionHeaders(c, result.sessionId);
      return c.json(
        anthropicMessageResponse({
          id: newAnthropicId(),
          model: result.modelId,
          content: result.text,
          stopReason: normalizeAnthropicStopReason(result.finishReason),
        }),
      );
    }

    const result = await service.stream({
      modelId: body.model,
      modeId: sessionPref.modeId,
      system,
      messages,
      maxOutputTokens: body.max_tokens,
      temperature: body.temperature,
      topP: body.top_p,
      stopSequences: body.stop_sequences,
      sessionId: sessionPref.sessionId,
      persistSession: sessionPref.persistSession,
      abortSignal: c.req.raw.signal,
    });

    const stream = new ReadableStream<Uint8Array>({
      start: async (controller) => {
        const encoder = new TextEncoder();

        try {
          const id = newAnthropicId();
          controller.enqueue(
            encoder.encode(
              sseEvent("message_start", {
                type: "message_start",
                message: {
                  id,
                  type: "message",
                  role: "assistant",
                  model: result.modelId,
                  content: [],
                  stop_reason: null,
                  stop_sequence: null,
                  usage: {
                    input_tokens: 0,
                    output_tokens: 0,
                  },
                },
              }),
            ),
          );
          if (result.sessionId) {
            controller.enqueue(
              encoder.encode(`: x-cursor-session-id=${result.sessionId}\n\n`),
            );
          }
          controller.enqueue(
            encoder.encode(
              sseEvent("content_block_start", {
                type: "content_block_start",
                index: 0,
                content_block: {
                  type: "text",
                  text: "",
                },
              }),
            ),
          );

          for await (const chunk of result.textStream) {
            controller.enqueue(
              encoder.encode(
                sseEvent("content_block_delta", {
                  type: "content_block_delta",
                  index: 0,
                  delta: {
                    type: "text_delta",
                    text: chunk,
                  },
                }),
              ),
            );
          }

          controller.enqueue(
            encoder.encode(
              sseEvent("content_block_stop", {
                type: "content_block_stop",
                index: 0,
              }),
            ),
          );
          controller.enqueue(
            encoder.encode(
              sseEvent("message_delta", {
                type: "message_delta",
                delta: {
                  stop_reason: normalizeAnthropicStopReason("stop"),
                  stop_sequence: null,
                },
                usage: {
                  output_tokens: 0,
                },
              }),
            ),
          );
          controller.enqueue(
            encoder.encode(
              sseEvent("message_stop", {
                type: "message_stop",
              }),
            ),
          );
          controller.close();
        } catch (error) {
          controller.enqueue(
            encoder.encode(
              sseEvent("error", {
                type: "error",
                error: {
                  type: "api_error",
                  message: getErrorMessage(error),
                },
              }),
            ),
          );
          controller.close();
        } finally {
          result.cleanup();
        }
      },
    });

    return new Response(stream, {
      headers: {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache, no-transform",
        connection: "keep-alive",
      },
    });
  });

  app.post("/v1/embeddings", () => unsupportedEndpoint("Embeddings are not supported by Cursor ACP"));
  app.post("/v1/images/generations", () => unsupportedEndpoint("Images are not supported by Cursor ACP"));
  app.post("/v1/audio/transcriptions", () => unsupportedEndpoint("Audio transcription is not supported by Cursor ACP"));
  app.post("/v1/audio/translations", () => unsupportedEndpoint("Audio translation is not supported by Cursor ACP"));
  app.post("/v1/audio/speech", () => unsupportedEndpoint("Audio speech is not supported by Cursor ACP"));
  app.post("/v1/moderations", () => unsupportedEndpoint("Moderations are not supported by Cursor ACP"));

  app.onError((error, c) => {
    if (error instanceof HttpError) {
      return jsonErrorResponse(error.status, {
        error: {
          message: error.message,
          type: error.code,
        },
      });
    }

    if (error instanceof z.ZodError) {
      return jsonErrorResponse(400, {
        error: {
          message: error.issues.map((issue) => issue.message).join("; "),
          type: "invalid_request_error",
        },
      });
    }

    if (error instanceof HTTPException) {
      return jsonErrorResponse(error.status, {
        error: {
          message: error.message,
          type: "http_exception",
        },
      });
    }

    console.error(error);
    return jsonErrorResponse(500, {
      error: {
        message: getErrorMessage(error),
        type: "internal_server_error",
      },
    });
  });

  return app;
}
