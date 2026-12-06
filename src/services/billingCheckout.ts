import { invoke } from "@/lib/invoke";
import { openUrl } from "@tauri-apps/plugin-opener";
import { appFetch } from "@/services/http";
import { checkoutRequiresEmailVerification } from "@/utils/emailVerification";
import { CAN_OPEN_CHECKOUT } from "@/services/distribution";
import { openPortal } from "@/utils/billing";

export const EMAIL_VERIFICATION_REQUIRED_EVENT = "voltius:email-verification-required";

export type BillingPlan = "pro" | "teams" | "business";
export type BillingInterval = "monthly" | "yearly";

export interface CheckoutOptions {
  seats?: number;
  interval?: BillingInterval;
}

async function readResponseBody(res: Response): Promise<unknown> {
  try {
    return await res.json();
  } catch {
    return null;
  }
}

export async function openBillingCheckout(plan: BillingPlan, options: CheckoutOptions = {}): Promise<boolean> {
  if (!CAN_OPEN_CHECKOUT) return false;
  const [serverUrl, jwt] = await Promise.all([
    invoke<string | null>("keychain_get", { key: "server_url" }),
    invoke<string | null>("keychain_get", { key: "jwt" }),
  ]);
  if (!serverUrl || !jwt) return false;

  const res = await appFetch(`${serverUrl}/v1/billing/checkout`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${jwt}` },
    body: JSON.stringify({
      plan,
      ...(options.seats !== undefined && { seats: options.seats }),
      ...(options.interval && { interval: options.interval }),
    }),
  });
  const body = await readResponseBody(res);

  if (!res.ok) {
    if (res.status === 409 && (body as { error?: unknown } | null)?.error === "ALREADY_SUBSCRIBED") {
      if (plan === "pro") return false;
      await openPortal({ upgrade: plan });
      return true;
    }
    if (checkoutRequiresEmailVerification(res.status, body)) {
      window.dispatchEvent(new CustomEvent(EMAIL_VERIFICATION_REQUIRED_EVENT));
    }
    return false;
  }

  const { checkout_url } = body as { checkout_url: string };
  await openUrl(checkout_url);
  return true;
}
