// ส่ง push message แจ้งเตือนแอดมินเมื่อบอทตอบไม่ได้
// หมายเหตุ: push นับรวมในโควตาข้อความรายเดือนของ LINE OA (reply ไม่นับ)
import { errMsg, getLineClient } from "./line";

export type NotifyReason = "handoff" | "gemini_error" | "sheet_unavailable";

const REASON_LABEL: Record<NotifyReason, string> = {
  handoff: "",
  gemini_error: " (ระบบ error: Gemini ขัดข้อง/timeout)",
  sheet_unavailable: " (ระบบ error: ดึง FAQ จาก Sheet ไม่ได้)",
};

const MAX_QUESTION_CHARS = 200;

/** นับจำนวน push ใน instance นี้ (รีเซ็ตเมื่อ Vercel เปิด instance ใหม่) */
let pushCount = 0;

/**
 * แจ้งแอดมิน · ไม่ throw เด็ดขาด — ถ้าพังแค่ log error
 */
export async function notifyAdmin(opts: {
  userId?: string;
  question: string;
  reason: NotifyReason;
}): Promise<void> {
  const adminId = process.env.ADMIN_LINE_USER_ID;
  if (!adminId) {
    console.error("[notify-admin] step=config failed: ADMIN_LINE_USER_ID is not set");
    return;
  }

  try {
    const client = getLineClient();
    const name = await getDisplayName(opts.userId);
    const question = truncate(opts.question, MAX_QUESTION_CHARS);

    const text =
      `🔔 ต้นกล้าตอบไม่ได้${REASON_LABEL[opts.reason]} · ลูกค้า: ${name} · ` +
      `คำถาม: ${question} · ตอบภายใน 1 ชม. ทาง LINE OA Manager`;

    await client.pushMessage({ to: adminId, messages: [{ type: "text", text }] });
    pushCount++;
    console.log(
      JSON.stringify({ tag: "push", ok: true, reason: opts.reason, pushCountThisInstance: pushCount }),
    );
  } catch (err) {
    console.error(`[notify-admin] step=push_message failed: ${errMsg(err)}`);
  }
}

async function getDisplayName(userId?: string): Promise<string> {
  if (!userId) return "(ไม่ทราบชื่อ)";
  try {
    const profile = await getLineClient().getProfile(userId);
    return profile.displayName;
  } catch (err) {
    // เช่น ลูกค้ายังไม่ได้เพิ่มเพื่อน → ดึงโปรไฟล์ไม่ได้
    console.warn(`[notify-admin] step=get_profile failed: ${errMsg(err)}`);
    return "(ไม่ทราบชื่อ)";
  }
}

function truncate(s: string, max: number): string {
  const chars = Array.from(s);
  return chars.length <= max ? s : chars.slice(0, max).join("") + "…";
}
