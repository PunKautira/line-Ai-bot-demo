// ดึง FAQ จาก Google Sheet (CSV) · parse · cache ใน memory 60 วินาที

export type FaqRow = { category: string; question: string; answer: string };

export type FaqResult = {
  rows: FaqRow[];
  /** FAQ ในรูป CSV ที่ทำความสะอาดแล้ว — ใช้ใส่ใน <faq> */
  csv: string;
  /** fresh = เพิ่งดึงมา · cache = ยังไม่เกิน 60 วิ · stale = ดึงใหม่ไม่ได้ เลยใช้ของเก่า */
  source: "fresh" | "cache" | "stale";
};

const CACHE_TTL_MS = 60_000;
const FETCH_TIMEOUT_MS = 2_500;

let cached: { rows: FaqRow[]; csv: string; fetchedAt: number } | null = null;
let inflight: Promise<FaqResult | null> | null = null;

/**
 * คืน FAQ (ใช้ cache ถ้ายังไม่เกิน 60 วิ)
 * ถ้าดึงไม่ได้ → ใช้ cache เก่าถ้ามี · ถ้าไม่มีเลย → คืน null
 */
export async function getFaq(): Promise<FaqResult | null> {
  if (cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
    return { rows: cached.rows, csv: cached.csv, source: "cache" };
  }
  // ถ้ามีหลายข้อความเข้ามาพร้อมกัน ให้ดึง Sheet แค่ครั้งเดียว
  inflight ??= refresh().finally(() => {
    inflight = null;
  });
  return inflight;
}

async function refresh(): Promise<FaqResult | null> {
  const url = process.env.SHEET_CSV_URL;
  try {
    if (!url) throw new Error("SHEET_CSV_URL is not set");

    const res = await fetch(url, {
      cache: "no-store",
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);

    const rows = parseFaq(await res.text());
    if (rows.length === 0) throw new Error("sheet has no valid FAQ rows");

    cached = { rows, csv: toCsv(rows), fetchedAt: Date.now() };
    console.log(`[sheet] fetched ok rows=${rows.length}`);
    return { rows, csv: cached.csv, source: "fresh" };
  } catch (err) {
    console.error(`[sheet] step=fetch_sheet failed: ${errMsg(err)}`);
    if (cached) {
      console.warn("[sheet] using stale cache");
      return { rows: cached.rows, csv: cached.csv, source: "stale" };
    }
    return null;
  }
}

/** แปลง CSV → แถว FAQ · หาคอลัมน์จากชื่อหัว · ข้ามแถวที่ question หรือ answer ว่าง */
function parseFaq(text: string): FaqRow[] {
  const table = parseCsv(text.replace(/^﻿/, ""));
  if (table.length < 2) return [];

  const header = table[0].map(normalizeHeader);
  const find = (names: string[]) => header.findIndex((h) => names.includes(h));
  const iCat = find(HEADER_ALIASES.category);
  const iQ = find(HEADER_ALIASES.question);
  const iA = find(HEADER_ALIASES.answer);
  if (iQ === -1 || iA === -1) {
    throw new Error(`missing columns, got header: ${header.join(",")}`);
  }

  return table
    .slice(1)
    .map((r) => ({
      category: (iCat === -1 ? "" : r[iCat] ?? "").trim(),
      question: (r[iQ] ?? "").trim(),
      answer: (r[iA] ?? "").trim(),
    }))
    .filter((r) => r.question !== "" && r.answer !== "");
}

/** ชื่อหัวคอลัมน์ที่ยอมรับ (ไทยหรืออังกฤษก็ได้) */
const HEADER_ALIASES = {
  category: ["category", "หมวด", "หมวดหมู่"],
  question: ["question", "คำถาม"],
  answer: ["answer", "คำตอบ"],
};

/** ตัดช่องว่าง / BOM / ช่องว่างล่องหน แล้วทำเป็นตัวพิมพ์เล็ก */
function normalizeHeader(h: string): string {
  return h.replace(/[﻿​ ]/g, "").trim().toLowerCase();
}

/** CSV parser แบบมาตรฐาน (รองรับ "..." ที่มี , หรือขึ้นบรรทัดใหม่ข้างใน) */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += c;
      }
    } else if (c === '"') {
      inQuotes = true;
    } else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += c;
    }
  }
  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

function toCsv(rows: FaqRow[]): string {
  const esc = (s: string) => (/[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  return [
    "category,question,answer",
    ...rows.map((r) => [r.category, r.question, r.answer].map(esc).join(",")),
  ].join("\n");
}

function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
