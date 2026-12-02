import "@livekit/components-styles";
import "./globals.css";
import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Meeting Interpreter",
  description: "Real-time translation powered by LiveKit Agents",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    // Browser extensions (Grammarly, ColorZilla, dark-mode tools) inject
    // attributes on <html>/<body> before hydration. Suppress only that
    // one-level attribute mismatch; children are still checked.
    <html lang="en" suppressHydrationWarning>
      <body suppressHydrationWarning>{children}</body>
    </html>
  );
}
