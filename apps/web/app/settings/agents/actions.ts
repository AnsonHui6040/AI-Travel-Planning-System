"use server";

import { revalidatePath } from "next/cache";
import { revokeAgentAction, type AgentActionResult } from "../../../lib/server/agents-core";
import { agentDeps } from "../../../lib/server/agents";

// 決策 0014 M1：撤銷 agent 的授權。Next.js 對 Server Action 比對 Origin 與 Host；登入與速率限制在 revokeAgentAction 內檢查（C-11）
export async function revokeAgent(_previous: AgentActionResult | null, form: FormData): Promise<AgentActionResult> {
  const result = await revokeAgentAction(await agentDeps(), form);
  if (result.ok) revalidatePath("/settings/agents");
  return result;
}
