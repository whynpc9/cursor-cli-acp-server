import { CursorACPService } from "../lib/cursor-acp.js";

const service = new CursorACPService();

try {
  const session = await service.listModels(true);
  console.log("Available models:", session.models?.availableModels?.length ?? 0);

  const result = await service.generate({
    modelId: session.models?.currentModelId,
    prompt: "Reply with exactly: ACP_OK",
  });

  console.log("Result:", result.text);
} finally {
  service.cleanupAll();
}
