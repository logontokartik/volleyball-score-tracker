import React from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import { useClubOptional } from '../ClubContext';

/**
 * The club's sections, rendered as a bottom tab bar on a phone and as text links in the
 * header from `sm:` up.
 *
 * The two surfaces deliberately list different things. A phone bar has room for four
 * thumb-sized tabs, so it carries the four places a player goes week to week — Live,
 * Schedule, Roster — and folds the rest (Completed, Archive, Admin, My sessions) into
 * More. The header has the width to show everything, and an extra click there buys
 * nothing. Both lists are built here, side by side, so a section added to one is in
 * plain view of the other — the failure mode when they live in separate files is a
 * section that exists on desktop and not on a phone, which is the device this app is
 * actually used on.
 *
 * My sessions is the exception the other way: the header has no room for a seventh link
 * at 640px, so on wider screens it lives in the account menu (src/Login.js).
 *
 * Admin rides along in the header for club admins. It started in the account menu,
 * which turned out to be somewhere nobody looked. On a phone it is the first thing in
 * More.
 *
 * NavLink puts `aria-current="page"` on the active anchor itself, so neither variant
 * sets it by hand.
 */
function useClubSections() {
  // Null outside the club routes — the directory, /super and the 404 render the same
  // header but have no club in scope.
  const club = useClubOptional();
  const slug = club?.slug;
  if (!slug) return null;
  // `end` only on the index: without it Live matches every sub-path and every tab
  // lights up at once.
  const live = { to: `/c/${slug}`, end: true, label: 'Live' };
  // A single session's page belongs to the Schedule tab — that is where it is reached from.
  const schedule = {
    to: `/c/${slug}/schedule`,
    end: false,
    label: 'Schedule',
    alsoActive: [`/c/${slug}/s`],
  };
  const roster = { to: `/c/${slug}/roster`, end: false, label: 'Roster' };
  return {
    header: [
      live,
      schedule,
      roster,
      { to: `/c/${slug}/completed`, end: false, label: 'Completed' },
      // Only clubs with a spreadsheet attached have an archive to show. Without this the
      // link leads every other club to an empty page for a feature they do not have.
      ...(club?.club?.archiveSheetId
        ? [{ to: `/c/${slug}/archive`, end: false, label: 'Archive' }]
        : []),
      // Club admins only. This is a UI gate; the /c/:slug/admin route checks the same
      // thing, and firestore.rules rejects every admin write regardless of either.
      ...(club?.isClubAdmin ? [{ to: `/c/${slug}/admin`, end: false, label: 'Admin' }] : []),
    ],
    bottom: [
      live,
      schedule,
      roster,
      // More stays lit on the pages it leads to, so a phone user on Completed or Admin
      // can still see which tab they came through.
      {
        to: `/c/${slug}/more`,
        end: false,
        label: 'More',
        alsoActive: ['completed', 'archive', 'admin', 'me'].map((p) => `/c/${slug}/${p}`),
      },
    ],
  };
}

function isAlsoActive(section, pathname) {
  return (section.alsoActive || []).some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

export default function ClubSectionNav({ variant }) {
  const all = useClubSections();
  const { pathname } = useLocation();
  if (!all) return null;
  const sections = variant === 'header' ? all.header : all.bottom;

  if (variant === 'header') {
    return (
      // Six links plus the club name and avatar have to fit at 640px, hence the
      // tighter gap than the community nav uses.
      <nav className="hidden sm:flex items-center gap-4" aria-label="Club sections">
        {sections.map((s) => (
          <NavLink
            key={s.to}
            to={s.to}
            end={s.end}
            className={({ isActive }) =>
              `min-h-[44px] flex items-center text-sm transition-colors ${
                isActive || isAlsoActive(s, pathname)
                  ? 'text-white font-semibold underline decoration-2 decoration-amber-400 underline-offset-8'
                  : 'text-slate-300 font-medium hover:text-white'
              }`
            }
          >
            {s.label}
          </NavLink>
        ))}
      </nav>
    );
  }

  return (
    <nav
      // Thumb-reachable on a phone held one-handed courtside, which is the whole point.
      // The safe-area padding keeps the labels clear of the iPhone home indicator.
      className="sm:hidden fixed bottom-0 inset-x-0 z-50 border-t border-slate-700/80 bg-slate-900/95 backdrop-blur-sm pb-[env(safe-area-inset-bottom)]"
      aria-label="Club sections"
    >
      {/* h-16 = 4rem. ClubLayout reserves exactly this much padding under the club
          pages; change one and change the other. */}
      <div className="flex h-16">
        {sections.map((s) => (
          <NavLink
            key={s.to}
            to={s.to}
            end={s.end}
            className={({ isActive }) =>
              `flex-1 min-h-[44px] flex flex-col items-center justify-center gap-1 text-xs transition-colors ${
                isActive || isAlsoActive(s, pathname) ? 'text-amber-400 font-bold' : 'text-slate-400 font-medium'
              }`
            }
          >
            {({ isActive: exact }) => {
              const isActive = exact || isAlsoActive(s, pathname);
              return (
                <>
                  {/* The active marker is a rule above the label rather than a filled
                      pill: filled shapes are reserved for actions in this app. */}
                  <span
                    aria-hidden="true"
                    className={`h-0.5 w-8 rounded-full ${isActive ? 'bg-amber-400' : 'bg-transparent'}`}
                  />
                  <span>{s.label}</span>
                </>
              );
            }}
          </NavLink>
        ))}
      </div>
    </nav>
  );
}
