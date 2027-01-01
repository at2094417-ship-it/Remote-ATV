import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import './globals.css';
import { Providers } from '@/components/Providers';

export const metadata: Metadata = {
  metadataBase: new URL(process.env.NEXT_PUBLIC_SITE_URL || 'http://localhost:3000'),
  title: {
    default: 'REMOTE ANDROID TV',
    template: '%s · REMOTE ANDROID TV',
  },
  description:
    'Turn your iPhone into a real Android TV remote. Local-network discovery, code-verified pairing and low-latency control through your own connector — no Firebase, no cloud database.',
  applicationName: 'REMOTE ANDROID TV',
  manifest: '/manifest.webmanifest',
  appleWebApp: {
    capable: true,
    statusBarStyle: 'black-translucent',
    title: 'Remote TV',
  },
  icons: {
    icon: [
      { url: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
      { url: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
    ],
    apple: [{ url: '/icons/apple-touch-icon.png', sizes: '180x180', type: 'image/png' }],
  },
  formatDetection: { telephone: false, email: false, address: false },
  other: {
    'mobile-web-app-capable': 'yes',
  },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  // 'cover' exposes the safe-area-inset-* env() vars used throughout the UI.
  viewportFit: 'cover',
  // Prevent Android Chrome from resizing the layout when the virtual keyboard
  // opens. The keyboard instead overlays the content instead of pushing it up.
  interactiveWidget: 'resizes-visual',
  themeColor: [
    { media: '(prefers-color-scheme: dark)', color: '#101114' },
    { media: '(prefers-color-scheme: light)', color: '#F3F5F9' },
  ],
};

const THEME_INIT = `(function(){try{var raw=localStorage.getItem('ratv.prefs.v1');var parsed=raw?JSON.parse(raw):null;var prefs=(parsed&&parsed.value)||parsed||{};var theme=prefs.theme||'dark';var resolved=theme==='system'?(window.matchMedia('(prefers-color-scheme: light)').matches?'light':'dark'):theme;document.documentElement.dataset.theme=resolved==='light'?'light':'dark';}catch(e){document.documentElement.dataset.theme='dark';}})();`;

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" data-theme="dark" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT }} />
      </head>
      <body className="min-h-[100dvh] bg-base font-sans text-ink antialiased">
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
