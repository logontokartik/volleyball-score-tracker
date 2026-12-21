import React from 'react';
import { initialsFromName } from '../profileUtils';

/**
 * A community profile's photo, or its initials. Shared by the Players directory and the
 * roster's add-from-profile search so a person looks the same in both places — which is
 * the point when the admin is deciding "is this the Sam I mean?".
 */
export default function ProfileAvatar({ photoURL, name, className = 'h-12 w-12 text-sm' }) {
  if (photoURL) {
    return (
      <img
        src={photoURL}
        alt=""
        className={`${className} shrink-0 rounded-full object-cover ring-2 ring-slate-700 group-hover:ring-amber-400/50 transition`}
      />
    );
  }
  return (
    <span
      aria-hidden="true"
      className={`${className} shrink-0 rounded-full bg-gradient-to-br from-amber-500/30 to-sky-500/20 ring-2 ring-slate-700 flex items-center justify-center font-display font-bold text-amber-200`}
    >
      {initialsFromName(name)}
    </span>
  );
}
