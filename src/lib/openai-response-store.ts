import type { ModelMessage } from "ai";

export interface OpenAIResponseContentPart {
  type: "input_text" | "output_text";
  text: string;
  annotations?: unknown[];
}

export interface OpenAIResponseInputItem {
  id: string;
  type: "message";
  role: "user" | "assistant" | "system" | "developer";
  content: OpenAIResponseContentPart[];
}

export interface OpenAIStoredResponse {
  id: string;
  createdAt: number;
  model: string;
  instructions?: string;
  inputItems: OpenAIResponseInputItem[];
  outputText: string;
  outputMessageId: string;
  sessionId?: string;
  finishReason: string;
  conversationMessages: ModelMessage[];
}

export class OpenAIResponseStore {
  private readonly responses = new Map<string, OpenAIStoredResponse>();

  set(response: OpenAIStoredResponse): void {
    this.responses.set(response.id, response);
  }

  get(id: string): OpenAIStoredResponse | undefined {
    return this.responses.get(id);
  }

  delete(id: string): boolean {
    return this.responses.delete(id);
  }

  toInputItemsList(id: string): {
    object: "list";
    data: OpenAIResponseInputItem[];
    first_id: string | null;
    last_id: string | null;
    has_more: false;
  } | null {
    const response = this.responses.get(id);
    if (!response) {
      return null;
    }

    const firstId = response.inputItems[0]?.id ?? null;
    const lastId = response.inputItems.at(-1)?.id ?? null;

    return {
      object: "list",
      data: response.inputItems,
      first_id: firstId,
      last_id: lastId,
      has_more: false,
    };
  }
}
