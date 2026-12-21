// src/MySessionsPage.js
//
// /c/:slug/me — placeholder until account linking lands (Task 5 of the club-sessions
// plan replaces this with the linked player's past and upcoming sessions). The route and
// the More entry exist now so the navigation does not change shape again later.
import React from 'react';
import { Link } from 'react-router-dom';
import { useClub } from './ClubContext';
import { cardQuiet, pageInnerNarrow, pageShell } from './communityUi';

export default function MySessionsPage() {
  const { slug } = useClub();
  return (
    <div className={pageShell}>
      <div className={`${pageInnerNarrow} space-y-4`}>
        <h1 className="text-2xl font-black text-white">My sessions</h1>
        <div className={`${cardQuiet} space-y-2 text-slate-300`}>
          <p>Coming soon: the sessions you have played and your upcoming ones, in one place.</p>
          <p className="text-sm text-slate-400">
            Until then, the{' '}
            <Link to={`/c/${slug}/schedule`} className="font-semibold text-amber-300 hover:text-amber-200">
              Schedule
            </Link>{' '}
            shows every session and who is coming.
          </p>
        </div>
      </div>
    </div>
  );
}
