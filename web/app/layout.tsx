import "@livekit/components-styles";
import "./globals.css";
import type { Metadata } from "next";
import localFont from "next/font/local";

// Inter (Latin subset, variable weight) from @fontsource-variable/inter 5.3.1,
// SIL OFL 1.1 (see fonts/OFL.txt). Committed rather than fetched from Google
// Fonts so `next build` works on machines without internet access.
const inter = localFont({
  src: "./fonts/inter-latin-wght-normal.woff2",
  weight: "100 900",
  style: "normal",
  display: "swap",
  variable: "--font-sans",
});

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
    <html lang="en" className={inter.variable} suppressHydrationWarning>
      <body suppressHydrationWarning>{children}</body>
    </html>
  );
}
