/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useState } from 'react';

const PAGES = [
  { label: 'Home (karna2.html)', path: '/karna2.html' },
  { label: 'Packages (package.html)', path: '/package.html' },
  { label: 'Book a Slot — Cashfree (booking slot.html)', path: '/booking%20slot.html' },
  { label: 'My Bookings — Supabase (booking status.html)', path: '/booking%20status.html' },
  { label: 'Track Status (track.html)', path: '/track.html' },
  { label: 'Admin Dashboard (FT Karna Admin/admin.html)', path: '/FT%20Karna%20Admin/admin.html' },
];

export default function App() {
  const [currentUrl, setCurrentUrl] = useState<string>('/karna2.html');
  const [showNavHelper, setShowNavHelper] = useState<boolean>(false);

  return (
    <div className="relative w-screen h-screen bg-black overflow-hidden flex flex-col">
      {showNavHelper ? (
        <div className="bg-zinc-950 border-b border-zinc-800 px-4 py-2 flex items-center justify-between gap-2 flex-wrap z-50 text-xs text-white">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="font-bold text-red-500 uppercase tracking-wider mr-2">
              FT Karnaa Pages:
            </span>
            {PAGES.map((p) => (
              <button
                key={p.path}
                type="button"
                onClick={() => setCurrentUrl(p.path)}
                className={`px-2.5 py-1 rounded font-bold transition cursor-pointer ${
                  currentUrl === p.path
                    ? 'bg-red-600 text-white'
                    : 'bg-zinc-900 text-zinc-300 hover:bg-zinc-800'
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={() => setShowNavHelper(false)}
            className="text-zinc-400 hover:text-white px-2 py-1 cursor-pointer"
          >
            Hide Bar ✕
          </button>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => setShowNavHelper(true)}
          title="Quick Page Switcher (Home / Booking / Track / Admin)"
          className="fixed bottom-3 left-3 z-50 bg-zinc-900/90 hover:bg-red-600 text-white text-[11px] font-bold px-3 py-1.5 rounded-md border border-zinc-700 shadow-lg transition cursor-pointer"
        >
          ⚡ Switch Page / Admin
        </button>
      )}

      <iframe
        key={currentUrl}
        src={currentUrl}
        title="FT Karnaa Website"
        className="w-full flex-1 border-0 bg-black"
      />
    </div>
  );
}
