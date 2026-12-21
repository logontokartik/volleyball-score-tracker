// src/ClubMorePage.js
//
// /c/:slug/more — the phone's overflow for club sections that do not earn a bottom tab.
// The header shows these as text links from `sm:` up, so this page only matters on a
// phone, but it renders fine anywhere in case someone follows a shared link.
import React from 'react';
import { Link } from 'react-router-dom';
import { useClub } from './ClubContext';
import { pageInnerNarrow, pageShell } from './communityUi';

export default function ClubMorePage() {
  const { slug, club, isClubAdmin } = useClub();
  // Same conditions as the header links in ClubSectionNav: an archive only for clubs with
  // a sheet attached, Admin only for admins (and the admin route re-checks regardless).
  const items = [
    ...(isClubAdmin
      ? [{ to: `/c/${slug}/admin`, label: 'Admin', hint: 'Tournaments, sessions and members' }]
      : []),
    { to: `/c/${slug}/me`, label: 'My sessions', hint: 'What you have played and what is next' },
    { to: `/c/${slug}/completed`, label: 'Completed', hint: 'Finished tournaments and winners' },
    ...(club?.archiveSheetId
      ? [{ to: `/c/${slug}/archive`, label: 'Archive', hint: 'Past seasons from the club spreadsheet' }]
      : []),
  ];

  return (
    <div className={pageShell}>
      <div className={`${pageInnerNarrow} space-y-4`}>
        <h1 className="text-2xl font-black text-white">More</h1>
        <ul className="overflow-hidden rounded-2xl border border-slate-700/60 bg-slate-900/70 divide-y divide-slate-800">
          {items.map((item) => (
            <li key={item.to}>
              <Link
                to={item.to}
                className="flex min-h-[56px] items-center justify-between gap-3 px-4 py-3 hover:bg-slate-800/60"
              >
                <span className="min-w-0">
                  <span className="block font-semibold text-white">{item.label}</span>
                  <span className="block text-xs text-slate-400 truncate">{item.hint}</span>
                </span>
                <span aria-hidden="true" className="text-xl text-slate-500">
                  ›
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
