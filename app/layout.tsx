import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Young Sprout LINE Bot",
  description: "LINE bot ต้นกล้า ตอบแชทลูกค้า Young Sprout ด้วย Gemini",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="th">
      <body style={{ fontFamily: "system-ui, sans-serif", margin: 40 }}>{children}</body>
    </html>
  );
}
