import "server-only";
import { toAgentGrants, type AgentDeps, type AgentGrant } from "./agents-core";
import { createSupabaseServerClient, supabaseGuardDeps } from "./supabase";

// 決策 0014 M1：以本人的 session 呼叫 Supabase Auth 的 OAuth grants（不使用 service role）

export async function agentDeps(): Promise<AgentDeps> {
  const guard = await supabaseGuardDeps();
  const session = await createSupabaseServerClient();
  return {
    getUser: guard.getUser,
    checkRateLimit: guard.checkRateLimit,
    revoke: async (clientId) => {
      const { error } = await session.auth.oauth.revokeGrant({ clientId });
      if (error) throw new Error("revoke failed");
    },
  };
}

export type AgentsView = { state: "signed_out" } | { state: "error" } | { state: "ok"; grants: AgentGrant[] };

export async function loadAgentGrants(): Promise<AgentsView> {
  const session = await createSupabaseServerClient();
  const { data: auth } = await session.auth.getUser();
  if (!auth.user) return { state: "signed_out" };
  const { data, error } = await session.auth.oauth.listGrants();
  if (error || !data) return { state: "error" };
  return { state: "ok", grants: toAgentGrants(data) };
}
