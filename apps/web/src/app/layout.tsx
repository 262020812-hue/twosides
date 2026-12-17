import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "TwoSides — Meet Someone New",
  description: "Connect with strangers across Bangladesh. One conversation at a time.",
};

/**
 * Viewport: device-width + viewport-fit=cover enables safe-area insets
 * (notch/home indicator). maximumScale is intentionally NOT restricted
 * (accessibility); inputs use 16px text to prevent iOS focus zoom.
 */
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#4f46e5",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-[100dvh] bg-gray-50 font-sans antialiased">{children}</body>
    </html>
  );
}
