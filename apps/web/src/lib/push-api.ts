import type { PushSubscriptionInput } from "@empulz/shared";
import { apiClient } from "./api-client";

export function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replaceAll("-", "+").replaceAll("_", "/");
  const rawData = atob(base64);
  const outputArray = new Uint8Array(new ArrayBuffer(rawData.length));
  for (let i = 0; i < rawData.length; i += 1) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export async function getVapidPublicKey(): Promise<{ vapidPublicKey: string }> {
  return apiClient<{ vapidPublicKey: string }>("/push/vapid-public-key", {
    method: "GET",
  });
}

export async function subscribePush(
  payload: PushSubscriptionInput,
): Promise<{ ok: true; id: string }> {
  return apiClient<{ ok: true; id: string }>("/push/subscribe", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function unsubscribePush(endpoint: string): Promise<{ ok: true; removed: boolean }> {
  return apiClient<{ ok: true; removed: boolean }>("/push/unsubscribe", {
    method: "POST",
    body: JSON.stringify({ endpoint }),
  });
}
