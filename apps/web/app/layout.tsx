import type { Metadata } from "next";
import type { ReactNode } from "react";

import { CookieNotice } from "./cookie-notice";
import { fontVariables } from "./fonts";
import { SiteFooter } from "./site-footer";
import { baseOpenGraph, baseTwitter, DEFAULT_DESCRIPTION, SITE_NAME, SITE_URL } from "./lib/site";
import "./styles.css";

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: {
    default: `${SITE_NAME} — совместные велопоездки`,
    template: `%s — ${SITE_NAME}`,
  },
  description: DEFAULT_DESCRIPTION,
  applicationName: SITE_NAME,
  openGraph: baseOpenGraph,
  twitter: baseTwitter,
  icons: {
    icon: "/icon.svg",
  },
};

interface RootLayoutProps {
  children: ReactNode;
}

export default function RootLayout({ children }: RootLayoutProps) {
  return (
    // Smooth scrolling is for in-page anchors; the attribute lets Next turn it off during route changes.
    <html lang="ru" data-scroll-behavior="smooth">
      <body className={`${fontVariables} typography-theme app-theme ym-disable-keys`}>
        {children}
        <SiteFooter />
        <CookieNotice />
      </body>
    </html>
  );
}
