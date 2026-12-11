import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { consentLoginPath, isAuthorizationId, redirectHost, scopeList } from "../../../lib/server/oauth-consent-core";
import { createSupabaseServerClient } from "../../../lib/server/supabase";
import { ConsentForm } from "./consent-form";
import "../../settings/settings.css";

// 決策 0014：MCP agent 的 OAuth 授權同意頁（Supabase Auth 的 authorization_url_path）。
// 顯示申請的應用程式、導回網址的主機與範圍，由本人允許或拒絕

export const metadata: Metadata = { title: "授權存取", referrer: "no-referrer" };
export const dynamic = "force-dynamic";

export default async function ConsentPage({ searchParams }: { searchParams: Promise<{ authorization_id?: string }> }) {
  const { authorization_id: authorizationId } = await searchParams;
  if (!isAuthorizationId(authorizationId)) {
    return (
      <main className="settings">
        <h1>授權存取</h1>
        <p role="status" className="status error">
          授權請求無效
        </p>
      </main>
    );
  }

  const session = await createSupabaseServerClient();
  const { data: auth } = await session.auth.getUser();
  if (!auth.user) redirect(consentLoginPath(authorizationId));

  const { data, error } = await session.auth.oauth.getAuthorizationDetails(authorizationId);
  if (data && "redirect_url" in data) redirect(data.redirect_url);
  if (error || !data) {
    return (
      <main className="settings">
        <h1>授權存取</h1>
        <p role="status" className="status error">
          授權請求無效或已過期，請回到應用程式重新發起
        </p>
      </main>
    );
  }

  const host = redirectHost(data.redirect_uri);
  const scopes = scopeList(data.scope);
  return (
    <main className="settings">
      <h1>授權存取</h1>
      <dl>
        <dt>應用程式</dt>
        <dd>{data.client.name}</dd>
        <dt>導回主機</dt>
        <dd>{host ?? "無法辨識"}</dd>
        <dt>範圍</dt>
        <dd>{scopes.length > 0 ? scopes.join("、") : "無"}</dd>
        <dt>登入帳號</dt>
        <dd>{data.user.email}</dd>
      </dl>
      <ConsentForm authorizationId={authorizationId} />
    </main>
  );
}
