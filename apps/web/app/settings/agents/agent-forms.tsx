"use client";

import { useActionState } from "react";
import { revokeAgent } from "./actions";

// 決策 0014 M1：已連接的 agent 清單，每項一個撤銷按鈕（送出前以 window.confirm 確認）
interface Grant {
  clientId: string;
  name: string;
  host: string | null;
  scopes: string[];
  grantedAt: string;
}

export function AgentList({ grants }: { grants: Array<Grant & { grantedLabel: string }> }) {
  const [state, action, pending] = useActionState(revokeAgent, null);
  return (
    <>
      <p role="status" aria-live="polite" className={state && !state.ok ? "status error" : "status"}>
        {state?.message ?? ""}
      </p>
      {grants.length === 0 ? <p>沒有已連接的 agent。</p> : null}
      <ul className="agent-list" aria-label="已連接的 agent">
        {grants.map((g) => (
          <li key={g.clientId} aria-label={g.name}>
            <form
              action={action}
              onSubmit={(event) => {
                if (!window.confirm(`撤銷「${g.name}」的授權？它的連線會立即中斷，之後要重新授權才能使用。`)) event.preventDefault();
              }}
            >
              <input type="hidden" name="clientId" value={g.clientId} />
              <span className="agent-name">{g.name}</span>
              <span className="agent-meta">
                {g.host ?? "無網址"}，{g.scopes.length > 0 ? g.scopes.join("、") : "無範圍"}，{g.grantedLabel}
              </span>
              <button className="danger" type="submit" disabled={pending}>
                撤銷
              </button>
            </form>
          </li>
        ))}
      </ul>
    </>
  );
}
