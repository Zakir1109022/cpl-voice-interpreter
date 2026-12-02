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
    // Browser extensions (Grammarly, ColorZilla, Dark Reader, ...) inject
    // attributes on <html>/<body> before React hydrates. Suppression applies
    // to these two elements' own attributes only, not to their children.
    <html lang="en" suppressHydrationWarning>
      <body suppressHydrationWarning>{children}</body>
    </html>
  );
}
