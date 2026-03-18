import type { ModelMessage } from "ai";
import { HttpError } from "./errors.js";

type UnknownRecord = Record<string, unknown>;

function asRecord(value: unknown, errorMessage: string): UnknownRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new HttpError(400, "invalid_request_error", errorMessage);
  }

  return value as UnknownRecord;
}

function stringFromUnknown(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }

  if (value == null) {
    return "";
  }

  return JSON.stringify(value);
}

export function joinDefined(values: Array<string | undefined>): string | undefined {
  const joined = values.map((value) => value?.trim()).filter(Boolean).join("\n\n");
  return joined.length > 0 ? joined : undefined;
}

export function extractTextFromOpenAIContent(content: unknown): string {
  if (typeof content === "string") {
    return content;
  }

  if (!Array.isArray(content)) {
    return stringFromUnknown(content);
  }

  const parts: string[] = [];
  for (const item of content) {
    const record = asRecord(item, "OpenAI message content blocks must be objects");
    const type = record.type;

    if (type === "text" && typeof record.text === "string") {
      parts.push(record.text);
      continue;
    }

    if (type === "input_text" && typeof record.text === "string") {
      parts.push(record.text);
      continue;
    }

    throw new HttpError(
      400,
      "invalid_request_error",
      `Unsupported OpenAI content part type: ${stringFromUnknown(type)}`,
    );
  }

  return parts.join("\n");
}

export function extractTextFromAnthropicContent(content: unknown): string {
  if (typeof content === "string") {
    return content;
  }

  if (!Array.isArray(content)) {
    return stringFromUnknown(content);
  }

  const parts: string[] = [];
  for (const item of content) {
    const record = asRecord(item, "Anthropic message content blocks must be objects");
    const type = record.type;

    if (type === "text" && typeof record.text === "string") {
      parts.push(record.text);
      continue;
    }

    throw new HttpError(
      400,
      "invalid_request_error",
      `Unsupported Anthropic content block type: ${stringFromUnknown(type)}`,
    );
  }

  return parts.join("\n");
}

export function normalizeOpenAIMessages(messages: unknown[]): {
  system?: string;
  messages: ModelMessage[];
} {
  const systemPrompts: string[] = [];
  const normalized: ModelMessage[] = [];

  for (const rawMessage of messages) {
    const message = asRecord(rawMessage, "Each OpenAI message must be an object");
    const role = message.role;
    const content = extractTextFromOpenAIContent(message.content);

    if (role === "system" || role === "developer") {
      systemPrompts.push(content);
      continue;
    }

    if (role === "user") {
      normalized.push({ role: "user", content });
      continue;
    }

    if (role === "assistant") {
      const toolCalls = Array.isArray(message.tool_calls)
        ? message.tool_calls.map((item) => stringFromUnknown(item)).join("\n")
        : "";
      normalized.push({
        role: "assistant",
        content: joinDefined([content, toolCalls]) ?? "",
      });
      continue;
    }

    if (role === "tool") {
      const toolName = typeof message.name === "string" ? message.name : undefined;
      normalized.push({
        role: "user",
        content: joinDefined([
          toolName ? `[Tool result: ${toolName}]` : "[Tool result]",
          content,
        ]) ?? "",
      });
      continue;
    }

    throw new HttpError(
      400,
      "invalid_request_error",
      `Unsupported OpenAI message role: ${stringFromUnknown(role)}`,
    );
  }

  return {
    system: joinDefined(systemPrompts),
    messages: normalized,
  };
}

export function normalizeAnthropicMessages(messages: unknown[]): ModelMessage[] {
  return messages.map((rawMessage) => {
    const message = asRecord(rawMessage, "Each Anthropic message must be an object");
    const role = message.role;
    const content = extractTextFromAnthropicContent(message.content);

    if (role === "user" || role === "assistant") {
      return {
        role,
        content,
      } satisfies ModelMessage;
    }

    throw new HttpError(
      400,
      "invalid_request_error",
      `Unsupported Anthropic message role: ${stringFromUnknown(role)}`,
    );
  });
}

export function normalizeSystemPrompt(input: unknown): string | undefined {
  if (input == null) {
    return undefined;
  }

  if (typeof input === "string") {
    return input;
  }

  if (!Array.isArray(input)) {
    return stringFromUnknown(input);
  }

  return input
    .map((item) => {
      const record = asRecord(item, "System content blocks must be objects");
      if (record.type === "text" && typeof record.text === "string") {
        return record.text;
      }

      throw new HttpError(
        400,
        "invalid_request_error",
        `Unsupported system content block type: ${stringFromUnknown(record.type)}`,
      );
    })
    .join("\n");
}

export function normalizeOpenAICompletionPrompt(prompt: unknown): string {
  if (typeof prompt === "string") {
    return prompt;
  }

  if (Array.isArray(prompt)) {
    return prompt.map((item) => stringFromUnknown(item)).join("\n");
  }

  throw new HttpError(400, "invalid_request_error", "prompt must be a string or string array");
}

export function normalizeOpenAIResponseInput(input: unknown): {
  system?: string;
  messages: ModelMessage[];
  inputItems: Array<{
    role: "user" | "assistant" | "system" | "developer";
    text: string;
  }>;
} {
  if (typeof input === "string") {
    return {
      messages: [
        {
          role: "user",
          content: input,
        },
      ],
      inputItems: [
        {
          role: "user",
          text: input,
        },
      ],
    };
  }

  if (!Array.isArray(input)) {
    throw new HttpError(
      400,
      "invalid_request_error",
      "input must be a string or an array of response input items",
    );
  }

  const systemPrompts: string[] = [];
  const messages: ModelMessage[] = [];
  const inputItems: Array<{
    role: "user" | "assistant" | "system" | "developer";
    text: string;
  }> = [];

  for (const rawItem of input) {
    const item = asRecord(rawItem, "Each response input item must be an object");
    const roleValue =
      item.type === "message" && typeof item.role === "string" ? item.role : item.role;
    const role =
      roleValue === "user" ||
      roleValue === "assistant" ||
      roleValue === "system" ||
      roleValue === "developer"
        ? roleValue
        : undefined;

    if (!role) {
      throw new HttpError(
        400,
        "invalid_request_error",
        `Unsupported response input role: ${stringFromUnknown(roleValue)}`,
      );
    }

    const content = item.content;
    let text = "";

    if (typeof content === "string") {
      text = content;
    } else if (Array.isArray(content)) {
      const parts: string[] = [];
      for (const rawPart of content) {
        const part = asRecord(rawPart, "Each response input content part must be an object");
        const type = part.type;
        if (
          (type === "input_text" || type === "output_text" || type === "text") &&
          typeof part.text === "string"
        ) {
          parts.push(part.text);
          continue;
        }

        throw new HttpError(
          400,
          "invalid_request_error",
          `Unsupported response input part type: ${stringFromUnknown(type)}`,
        );
      }
      text = parts.join("\n");
    } else {
      throw new HttpError(
        400,
        "invalid_request_error",
        "Response input content must be a string or array",
      );
    }

    inputItems.push({ role, text });

    if (role === "system" || role === "developer") {
      systemPrompts.push(text);
      continue;
    }

    messages.push({
      role,
      content: text,
    });
  }

  return {
    system: joinDefined(systemPrompts),
    messages,
    inputItems,
  };
}
