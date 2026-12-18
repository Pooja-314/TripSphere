import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { Header } from '@/components/Header';
import './globals.css';
import { Providers } from './providers';

export const metadata: Metadata = {
  title: 'TripSphere — stays across India',
  description: 'Search, compare and book hotels with real-time availability.',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <Providers>
          <Header />
          <main className="mx-auto min-h-[70vh] max-w-7xl px-4 py-8">{children}</main>
          <footer className="border-t border-ink/10 py-8 text-center text-xs text-ink-soft">
            TripSphere · synthetic demo data · payments run in a simulated sandbox, no real charges
          </footer>
        </Providers>
      </body>
    </html>
  );
}
