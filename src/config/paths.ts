import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { join } from "node:path";

const EXTENSION_DIR_NAME = "ai-git-commit";

/** 返回扩展的全局数据目录 ~/.pi/agent/ai-git-commit/。 */
export function getGlobalExtensionDir(): string {
  return join(getAgentDir(), EXTENSION_DIR_NAME);
}
