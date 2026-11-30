// รับข้อความจาก LINE → verify signature → ดึง FAQ → ถาม Gemini → reply กลับ → (ถ้าจำเป็น) แจ้งแอดมิน
import { after } from "next/server";
import { validateSignature, type webhook } from "@line/bot-sdk";
import {
  DEFAULT_REPLY,
  ENABLE_MYID_COMMAND,
  ERROR_REPLY,
  HEALTH_KEYWORDS,
  HEALTH_PREFIX,
  MYID_COMMAND,
} from "@/lib/constants";
import { getFaq } from "@/lib/sheet";
import { askGemini } from "@/lib/gemini";
import { notifyAdmin, type NotifyReason } from "@/lib/notify-admin";
import { errMsg, getLineClient } from "@/lib/line";

// ให้งานแจ้งแอดมิน (ทำหลังส่ง response แล้ว) มีเวลาพอ
export const maxDuration = 30;

/** ทั้งหมดต้อง reply เสร็จภายใน 10 วิ → ให้ Gemini จบภายใน 9 วิหลังรับ request (เผื่อเวลา reply) */
const REPLY_DEADLINE_MS = 9_000;
const GEMINI_TIMEOUT_MS = 8_000;

type AdminNotice = { userId?: string; question: string; reason: NotifyReason };

/** เปิด URL นี้ในเบราว์เซอร์เพื่อเช็คว่า deploy ขึ้นแล้ว */
export function GET() {
  return new Response("LINE webhook is running 🌱");
}

export async function POST(request: Request) {
  const startedAt = Date.now();

  // 1) verify signature
  const channelSecret = process.env.LINE_CHANNEL_SECRET;
  if (!channelSecret) {
    console.error("[webhook] step=config failed: LINE_CHANNEL_SECRET is not set");
    return new Response("Server misconfigured", { status: 500 });
  }
  const signature = request.headers.get("x-line-signature") ?? "";
  const body = await request.text();
  if (!signature || !validateSignature(body, channelSecret, signature)) {
    console.warn("[webhook] step=verify_signature failed: invalid signature");
    return new Response("Invalid signature", { status: 401 });
  }

  // ตั้งแต่ตรงนี้ไป return 200 เสมอ (ไม่งั้น LINE จะส่งซ้ำ)
  let payload: webhook.CallbackRequest;
  try {
    payload = JSON.parse(body) as webhook.CallbackRequest;
  } catch (err) {
    console.error(`[webhook] step=parse_body failed: ${errMsg(err)}`);
    return new Response("OK");
  }

  // 2) วนทุก event (ทำพร้อมกัน)
  const notices: AdminNotice[] = [];
  await Promise.all(
    (payload.events ?? []).map(async (event) => {
      try {
        const notice = await handleEvent(event, startedAt);
        if (notice) notices.push(notice);
      } catch (err) {
        console.error(`[webhook] step=handle_event failed: ${errMsg(err)}`);
      }
    }),
  );

  // 8) หลัง reply แล้ว ค่อยแจ้งแอดมิน (ทำหลังส่ง response · พังก็ไม่กระทบลูกค้า)
  if (notices.length > 0) {
    after(async () => {
      for (const n of notices) await notifyAdmin(n);
    });
  }

  return new Response("OK");
}

/** จัดการ 1 event · คืนข้อมูลแจ้งแอดมินถ้าต้องส่งต่อ */
async function handleEvent(
  event: webhook.Event,
  startedAt: number,
): Promise<AdminNotice | null> {
  if (event.type !== "message" || !event.replyToken) return null;

  const replyToken = event.replyToken;
  const userId = event.source?.userId;

  // สติกเกอร์ / รูป / อื่นๆ ที่ไม่ใช่ข้อความ → DEFAULT_REPLY
  if (event.message.type !== "text") {
    await reply(replyToken, DEFAULT_REPLY);
    logOutcome("non_text", startedAt);
    return null;
  }

  const question = event.message.text;

  // โหมดชั่วคราว: #myid → ตอบ userId ของคนที่พิมพ์ (ปิดก่อนใช้จริง)
  if (ENABLE_MYID_COMMAND && question.trim().toLowerCase() === MYID_COMMAND) {
    await reply(replyToken, userId ? `userId ของคุณคือ\n${userId}` : "ไม่พบ userId ครับ");
    logOutcome("myid", startedAt);
    return null;
  }

  // 3) ดึง FAQ
  const faq = await getFaq();
  if (!faq) {
    await reply(replyToken, DEFAULT_REPLY);
    logOutcome("sheet_unavailable", startedAt);
    return { userId, question, reason: "sheet_unavailable" };
  }

  // 4) ถาม Gemini (timeout 8 วิ หรือน้อยกว่าถ้าเวลาเหลือไม่พอ)
  const timeoutMs = Math.max(
    1_000,
    Math.min(GEMINI_TIMEOUT_MS, startedAt + REPLY_DEADLINE_MS - Date.now()),
  );
  let result;
  try {
    result = await askGemini(question, faq.csv, timeoutMs);
  } catch (err) {
    console.error(`[webhook] step=gemini failed: ${errMsg(err)}`);
    await reply(replyToken, ERROR_REPLY);
    logOutcome("gemini_error", startedAt);
    return { userId, question, reason: "gemini_error" };
  }

  // 6) ส่งต่อแอดมิน
  if (result.handoff) {
    const prefix = isHealthQuestion(question) ? HEALTH_PREFIX : "";
    await reply(replyToken, prefix + DEFAULT_REPLY);
    logOutcome(prefix ? "handoff_health" : "handoff", startedAt);
    return { userId, question, reason: "handoff" };
  }

  // 7) ตอบปกติ
  await reply(replyToken, result.text);
  logOutcome("answered", startedAt);
  return null;
}

/** reply ลูกค้า · ไม่ throw (เช่น token หมดอายุ → log อย่างเดียว) */
async function reply(replyToken: string, text: string): Promise<void> {
  try {
    await getLineClient().replyMessage({
      replyToken,
      messages: [{ type: "text", text }],
    });
  } catch (err) {
    console.error(`[webhook] step=reply_message failed: ${errMsg(err)}`);
  }
}

function isHealthQuestion(text: string): boolean {
  return HEALTH_KEYWORDS.some((k) => text.includes(k));
}

/** log สรุปผลต่อข้อความ (ไม่มีข้อความลูกค้า / userId) */
function logOutcome(outcome: string, startedAt: number): void {
  console.log(JSON.stringify({ tag: "webhook", outcome, ms: Date.now() - startedAt }));
}
