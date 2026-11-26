import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "pumbaaX",
  description: "Pick the best resume, ATS score and application email for a job description.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
