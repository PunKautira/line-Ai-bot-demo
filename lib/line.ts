// LINE client ตัวเดียวใช้ร่วมกันทั้งโปรเจกต์ (ใช้ client ตัวใหม่ของ v11)
import { messagingApi } from "@line/bot-sdk";

let client: messagingApi.MessagingApiClient | null = null;

export function getLineClient(): messagingApi.MessagingApiClient {
  const channelAccessToken = process.env.LINE_CHANNEL_ACCESS_TOKEN;
  if (!channelAccessToken) throw new Error("LINE_CHANNEL_ACCESS_TOKEN is not set");
  client ??= new messagingApi.MessagingApiClient({ channelAccessToken });
  return client;
}

export function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
