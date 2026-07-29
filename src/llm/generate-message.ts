import { complete, type UserMessage } from "@earendil-works/pi-ai/compat";
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";

import type {
  CommitConfig,
  GeneratedCommitMessage,
} from "../types.ts";
import {
  formatSafeErrorDetail,
  parseCommitCompletionResponse,
} from "./parse-response.ts";

type SelectedModel = NonNullable<ExtensionCommandContext["model"]>;
type ModelAuthResult = Awaited<
  ReturnType<ExtensionCommandContext["modelRegistry"]["getApiKeyAndHeaders"]>
>;

/** 根据配置选择侧通道模型，但不修改当前会话模型。 */
function resolveModel(
  config: CommitConfig,
  ctx: ExtensionCommandContext,
): SelectedModel {
  if (config.provider !== null && config.model !== null) {
    const configuredModel = ctx.modelRegistry.find(config.provider, config.model);
    if (!configuredModel) {
      throw new Error(
        `Configured model ${config.provider}/${config.model} was not found in the Pi model registry. Check provider and model in ai-commit.json.`,
      );
    }
    return configuredModel;
  }

  if (!ctx.model) {
    throw new Error(
      "No model is available in the current session. Select a model in Pi or configure provider and model in ai-commit.json.",
    );
  }
  return ctx.model;
}

/** 根据模型上限约束本次侧通道输出 token 数。 */
function selectMaxTokens(configured: number, modelMaximum?: number): number {
  if (!modelMaximum || !Number.isFinite(modelMaximum) || modelMaximum <= 0) {
    return configured;
  }
  return Math.max(1, Math.min(configured, Math.floor(modelMaximum)));
}

/** 获取模型认证信息，并为注册表异常补充可执行诊断。 */
async function getModelAuth(
  model: SelectedModel,
  modelLabel: string,
  ctx: ExtensionCommandContext,
): Promise<ModelAuthResult> {
  try {
    return await ctx.modelRegistry.getApiKeyAndHeaders(model);
  } catch (error) {
    throw new Error(
      `Failed to resolve credentials for model ${modelLabel}: ${formatSafeErrorDetail(error)} Check provider, model, and credentials in Pi.`,
    );
  }
}

/** 使用选定模型发起独立的侧通道调用并生成提交信息。 */
export async function generateCommitMessage(
  config: CommitConfig,
  prompt: string,
  ctx: ExtensionCommandContext,
  signal?: AbortSignal,
): Promise<GeneratedCommitMessage> {
  const model = resolveModel(config, ctx);
  const modelLabel = `${model.provider}/${model.id}`;
  const maxOutputTokens = selectMaxTokens(
    config.maxOutputTokens,
    model.maxTokens,
  );
  const auth = await getModelAuth(model, modelLabel, ctx);
  if (!auth.ok) {
    throw new Error(
      `Unable to authenticate or configure model ${modelLabel}: ${formatSafeErrorDetail(auth.error)} Check provider, model, and credentials in Pi.`,
    );
  }

  const userMessage: UserMessage = {
    role: "user",
    content: [{ type: "text", text: prompt }],
    timestamp: Date.now(),
  };

  let response: Awaited<ReturnType<typeof complete>>;
  try {
    response = await complete(
      model,
      {
        systemPrompt: config.systemPrompt,
        messages: [userMessage],
      },
      {
        apiKey: auth.apiKey,
        headers: auth.headers,
        env: auth.env,
        signal,
        maxTokens: maxOutputTokens,
        cacheRetention: "none",
      },
    );
  } catch (error) {
    if (signal?.aborted) {
      throw new Error("Commit message generation was cancelled.");
    }
    throw new Error(
      `Model request for ${modelLabel} failed before a response was returned: ${formatSafeErrorDetail(error)} Check provider, model, credentials, base URL, and network connection.`,
    );
  }

  return {
    message: parseCommitCompletionResponse(response, {
      modelLabel,
      maxOutputTokens,
    }),
    modelLabel,
  };
}
