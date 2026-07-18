import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "JournalFit - Academic Journal Strategy Copilot",
  description:
    "Turn a manuscript into an evidence-backed journal strategy report using OpenAlex-powered journal discovery and editorial-fit scoring."
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
