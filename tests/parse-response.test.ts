import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";

import {
  formatSafeErrorDetail,
  parseCommitCompletionResponse,
  type CommitCompletionResponse,
} from "../src/llm/parse-response.ts";
import { createRequestAbortContext } from "../src/llm/request-abort.ts";

const CONTEXT = { modelLabel: "provider/model", maxOutputTokens: 2048 };

/** 构造只包含文本块的成功响应。 */
function createTextResponse(text: string): CommitCompletionResponse {
  return {
    content: [{ type: "text", text }],
    stopReason: "stop",
  };
}

test("formatSafeErrorDetail 脱敏 Authorization 与 Bearer 凭据", () => {
  const detail = formatSafeErrorDetail(
    new Error("request failed: Authorization: Bearer sk-secret-token"),
  );
  assert.ok(detail.includes("[REDACTED]"));
  assert.ok(!detail.includes("sk-secret-token"));
});

test("formatSafeErrorDetail 脱敏 api key 与 URL query token", () => {
  const detail = formatSafeErrorDetail(
    new Error("api_key=abc123 and https://host/path?token=xyz789"),
  );
  assert.ok(!detail.includes("abc123"));
  assert.ok(!detail.includes("xyz789"));
});

test("formatSafeErrorDetail 截断超长错误详情", () => {
  const detail = formatSafeErrorDetail(new Error("x".repeat(2_000)));
  assert.ok(detail.length <= 601);
  assert.ok(detail.endsWith("…"));
});

test("parseCommitCompletionResponse 返回纯文本提交信息", () => {
  const message = parseCommitCompletionResponse(createTextResponse("feat: add feature"), CONTEXT);
  assert.equal(message, "feat: add feature");
});

test("parseCommitCompletionResponse 剥离 Markdown 代码块包装", () => {
  const message = parseCommitCompletionResponse(
    createTextResponse("```text\nfix: resolve bug\n```"),
    CONTEXT,
  );
  assert.equal(message, "fix: resolve bug");
});

test("parseCommitCompletionResponse 剥离常见标签前缀", () => {
  const message = parseCommitCompletionResponse(
    createTextResponse("Commit message: chore: cleanup"),
    CONTEXT,
  );
  assert.equal(message, "chore: cleanup");
});

test("parseCommitCompletionResponse 合并多个文本块", () => {
  const message = parseCommitCompletionResponse(
    {
      content: [
        { type: "text", text: "feat: subject" },
        { type: "text", text: "- detail" },
      ],
      stopReason: "stop",
    },
    CONTEXT,
  );
  assert.equal(message, "feat: subject\n- detail");
});

test("parseCommitCompletionResponse 各失败停止原因抛出可执行错误", () => {
  assert.throws(
    () => parseCommitCompletionResponse({ content: [], stopReason: "aborted" }, CONTEXT),
    /cancelled/,
  );
  assert.throws(
    () =>
      parseCommitCompletionResponse(
        { content: [], stopReason: "error", errorMessage: "boom" },
        CONTEXT,
      ),
    /boom/,
  );
  assert.throws(
    () => parseCommitCompletionResponse({ content: [], stopReason: "length" }, CONTEXT),
    /maxOutputTokens/,
  );
  assert.throws(
    () => parseCommitCompletionResponse({ content: [], stopReason: "toolUse" }, CONTEXT),
    /tool call/,
  );
});

test("parseCommitCompletionResponse 空内容与空包装均抛错", () => {
  assert.throws(
    () => parseCommitCompletionResponse({ content: [], stopReason: "stop" }, CONTEXT),
    /no text content/,
  );
  assert.throws(
    () => parseCommitCompletionResponse(createTextResponse("```\n\n```"), CONTEXT),
    /no usable commit message/,
  );
});

test("parseCommitCompletionResponse 拒绝包含 NUL 的消息", () => {
  assert.throws(
    () => parseCommitCompletionResponse(createTextResponse("feat: bad\0message"), CONTEXT),
    /NUL/,
  );
});

test("createRequestAbortContext 将 timeout 记录为首个中止来源", async () => {
  const context = createRequestAbortContext(5);
  await delay(15);
  assert.equal(context.signal?.aborted, true);
  assert.equal(context.getCause(), "timeout");
  context.dispose();
});

test("createRequestAbortContext 保留先发生的外部取消来源", async () => {
  const externalController = new AbortController();
  const context = createRequestAbortContext(10, externalController.signal);
  externalController.abort();
  await delay(20);
  assert.equal(context.signal?.aborted, true);
  assert.equal(context.getCause(), "external");
  context.dispose();
});

test("createRequestAbortContext dispose 后不会继续触发 timeout", async () => {
  const context = createRequestAbortContext(5);
  context.dispose();
  await delay(15);
  assert.equal(context.signal?.aborted, false);
  assert.equal(context.getCause(), undefined);
});
