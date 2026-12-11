"use client";

import { useActionState } from "react";
import { decideAuthorization } from "./actions";

export function ConsentForm({ authorizationId }: { authorizationId: string }) {
  const [state, action, pending] = useActionState(decideAuthorization, null);
  return (
    <form action={action}>
      <input type="hidden" name="authorization_id" value={authorizationId} />
      <button className="primary" type="submit" name="decision" value="approve" disabled={pending}>
        允許
      </button>
      <button className="secondary" type="submit" name="decision" value="deny" disabled={pending}>
        拒絕
      </button>
      {state && !state.ok ? (
        <p role="status" className="status error">
          {state.message}
        </p>
      ) : null}
    </form>
  );
}
