"use server";

import { redirect } from "next/navigation";
import { decideConsent, type ConsentResult } from "../../../lib/server/oauth-consent-core";
import { createSupabaseServerClient } from "../../../lib/server/supabase";

// 決策 0014：以本人的 session 核准或拒絕 OAuth 授權請求，成功後導向 client 的 redirect URL

export async function decideAuthorization(_previous: ConsentResult | null, form: FormData): Promise<ConsentResult> {
  const session = await createSupabaseServerClient();
  const result = await decideConsent(
    {
      getUser: async () => {
        const { data } = await session.auth.getUser();
        return data.user ? { id: data.user.id } : null;
      },
      approve: async (id) => {
        const { data, error } = await session.auth.oauth.approveAuthorization(id, { skipBrowserRedirect: true });
        if (error || !data) throw new Error("approve failed");
        return { redirectUrl: data.redirect_url };
      },
      deny: async (id) => {
        const { data, error } = await session.auth.oauth.denyAuthorization(id, { skipBrowserRedirect: true });
        if (error || !data) throw new Error("deny failed");
        return { redirectUrl: data.redirect_url };
      },
    },
    form.get("decision"),
    form.get("authorization_id"),
  );
  if (result.ok) redirect(result.redirectUrl);
  return result;
}
