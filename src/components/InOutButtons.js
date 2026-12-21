// src/components/InOutButtons.js
//
// The big In / Out pair used wherever a player answers for themselves (RSVP link page,
// My sessions). Pressed state is the filled colour; 48px tall for thumbs at a gym door.
import React from 'react';

export default function InOutButtons({ value, onChange, disabled }) {
  const base =
    'min-h-[48px] flex-1 rounded-xl border text-base font-bold transition active:scale-[0.98] disabled:opacity-50';
  return (
    <div className="flex gap-2" role="group" aria-label="Your answer">
      <button
        type="button"
        aria-pressed={value === 'in'}
        disabled={disabled}
        onClick={() => onChange('in')}
        className={`${base} ${
          value === 'in'
            ? 'border-emerald-400 bg-emerald-500 text-slate-950'
            : 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20'
        }`}
      >
        In
      </button>
      <button
        type="button"
        aria-pressed={value === 'out'}
        disabled={disabled}
        onClick={() => onChange('out')}
        className={`${base} ${
          value === 'out'
            ? 'border-rose-400 bg-rose-500 text-slate-950'
            : 'border-rose-500/40 bg-rose-500/10 text-rose-300 hover:bg-rose-500/20'
        }`}
      >
        Out
      </button>
    </div>
  );
}
