import type { Metadata } from "next";
import { formatGrantedAt } from "../../../lib/server/agents-core";
import { loadAgentGrants } from "../../../lib/server/agents";
import { AgentList } from "./agent-forms";
import "../settings.css";

// 決策 0014 M1：已連接的 agent（OAuth 授權）。只列出本人的授權，可撤銷

export const metadata: Metadata = { title: "已連接的 agent" };
export const dynamic = "force-dynamic";

export default async function AgentsPage() {
  const view = await loadAgentGrants();
  return (
    <main className="settings">
      <h1>已連接的 agent</h1>
      {view.state === "signed_out" ? <p>請先登入。</p> : null}
      {view.state === "error" ? (
        <p role="status" className="status error">
          無法讀取授權清單，請稍後再試
        </p>
      ) : null}
      {view.state === "ok" ? <AgentList grants={view.grants.map((g) => ({ ...g, grantedLabel: formatGrantedAt(g.grantedAt) }))} /> : null}
    </main>
  );
}
