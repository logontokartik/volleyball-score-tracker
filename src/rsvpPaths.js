// src/rsvpPaths.js
//
// The in-app path of a player's RSVP magic link. No imports on purpose: the admin UI
// builds share links with it in the browser, and the reminder cron (api/, Node) builds
// the same links for email — one definition means a link in an email can never point at
// a route the app no longer serves.
export function rsvpPath(slug, token) {
  return `/c/${encodeURIComponent(String(slug || ''))}/r/${encodeURIComponent(String(token || ''))}`;
}
