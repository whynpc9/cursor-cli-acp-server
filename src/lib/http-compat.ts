import { randomUUID } from "node:crypto";

export function sseEvent(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

export function sseData(data: unknown): string {
  return `data: ${JSON.stringify(data)}\n\n`;
}

export function openAiChatCompletionChunk(params: {
  id: string;
  model: string;
  created: number;
  content?: string;
  finishReason?: string | null;
  includeRole?: boolean;
}): Record<string, unknown> {
  return {
    id: params.id,
    object: "chat.completion.chunk",
    created: params.created,
    model: params.model,
    choices: [
      {
        index: 0,
        delta: {
          ...(params.includeRole ? { role: "assistant" } : {}),
          ...(params.content ? { content: params.content } : {}),
        },
        finish_reason: params.finishReason ?? null,
      },
    ],
  };
}

export function openAiChatCompletionResponse(params: {
  id: string;
  model: string;
  created: number;
  content: string;
  finishReason: string;
}): Record<string, unknown> {
  return {
    id: params.id,
    object: "chat.completion",
    created: params.created,
    model: params.model,
    choices: [
      {
        index: 0,
        message: {
          role: "assistant",
          content: params.content,
        },
        finish_reason: params.finishReason,
      },
    ],
    usage: {
      prompt_tokens: 0,
      completion_tokens: 0,
      total_tokens: 0,
    },
  };
}

export function anthropicMessageResponse(params: {
  id: string;
  model: string;
  content: string;
  stopReason: string;
}): Record<string, unknown> {
  return {
    id: params.id,
    type: "message",
    role: "assistant",
    model: params.model,
    content: [
      {
        type: "text",
        text: params.content,
      },
    ],
    stop_reason: params.stopReason,
    stop_sequence: null,
    usage: {
      input_tokens: 0,
      output_tokens: 0,
    },
  };
}

export function newOpenAIResponseId(): string {
  return `resp_${randomUUID().replaceAll("-", "")}`;
}

export function newOpenAIMessageId(): string {
  return `msg_${randomUUID().replaceAll("-", "")}`;
}

export function newOpenAICompletionId(): string {
  return `cmpl_${randomUUID().replaceAll("-", "")}`;
}

export function openAIModelObject(params: {
  id: string;
  created: number;
  displayName?: string;
}): Record<string, unknown> {
  return {
    id: params.id,
    object: "model",
    created: params.created,
    owned_by: "cursor-cli",
    ...(params.displayName ? { display_name: params.displayName } : {}),
  };
}

export function openAICompletionResponse(params: {
  id: string;
  model: string;
  created: number;
  text: string;
  finishReason: string;
}): Record<string, unknown> {
  return {
    id: params.id,
    object: "text_completion",
    created: params.created,
    model: params.model,
    choices: [
      {
        text: params.text,
        index: 0,
        logprobs: null,
        finish_reason: params.finishReason,
      },
    ],
    usage: {
      prompt_tokens: 0,
      completion_tokens: 0,
      total_tokens: 0,
    },
  };
}

export function openAICompletionChunk(params: {
  id: string;
  model: string;
  created: number;
  text?: string;
  finishReason?: string | null;
}): Record<string, unknown> {
  return {
    id: params.id,
    object: "text_completion",
    created: params.created,
    model: params.model,
    choices: [
      {
        text: params.text ?? "",
        index: 0,
        logprobs: null,
        finish_reason: params.finishReason ?? null,
      },
    ],
  };
}

export function openAIResponseObject(params: {
  id: string;
  createdAt: number;
  model: string;
  outputText: string;
  outputMessageId: string;
  instructions?: string;
  status?: "completed" | "in_progress";
}): Record<string, unknown> {
  return {
    id: params.id,
    object: "response",
    created_at: params.createdAt,
    status: params.status ?? "completed",
    error: null,
    incomplete_details: null,
    instructions: params.instructions ?? null,
    model: params.model,
    output: [
      {
        id: params.outputMessageId,
        type: "message",
        status: params.status ?? "completed",
        role: "assistant",
        content: [
          {
            type: "output_text",
            text: params.outputText,
            annotations: [],
          },
        ],
      },
    ],
    output_text: params.outputText,
    parallel_tool_calls: true,
    usage: {
      input_tokens: 0,
      input_tokens_details: {
        cached_tokens: 0,
      },
      output_tokens: 0,
      output_tokens_details: {
        reasoning_tokens: 0,
      },
      total_tokens: 0,
    },
    text: {
      format: {
        type: "text",
      },
    },
  };
}

export function openAIResponseDeletedObject(id: string): Record<string, unknown> {
  return {
    id,
    object: "response.deleted",
    deleted: true,
  };
}

export function newOpenAIId(): string {
  return `chatcmpl_${randomUUID().replaceAll("-", "")}`;
}

export function newAnthropicId(): string {
  return `msg_${randomUUID().replaceAll("-", "")}`;
}
