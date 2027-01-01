import fs from 'fs';
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { doc, collection, getDoc, setDoc, updateDoc, deleteDoc, deleteField, writeBatch, collectionGroup, query, where, getDocs, orderBy, startAt, endAt, limit, serverTimestamp, Timestamp } from 'firebase/firestore';

const env = await initializeTestEnvironment({
  projectId: 'demo-clubs',
  firestore: { rules: fs.readFileSync(process.env.RULES_FILE,'utf8'), host:'127.0.0.1', port:8080 },
});
let pass=0, fail=0;
const t = async (l, fn) => { try { await fn(); console.log(`ok   ${l}`); pass++; }
  catch(e){ console.log(`FAIL ${l}\n     ${String(e.message).split('\n')[0]}`); fail++; } };

const ctx = (uid, email, verified=true) =>
  env.authenticatedContext(uid, email ? { email, email_verified: verified } : {}).firestore();

const superA = ctx('super','logontokartik@gmail.com');
const gAdmin = ctx('ga','gvbladmin@example.com');
const gScore = ctx('gs','gvblscorer@example.com');
const outsid = ctx('out','outsider@example.com');
const unver  = ctx('uv','invited@example.com', false);
const invited= ctx('iv','invited@example.com', true);
const anon   = env.unauthenticatedContext().firestore();

const TOURN = { name:'Summer', teams:['Black','Yellow'], scores:[], finalsMatches:[], scheduleSlots:[] };

await env.withSecurityRulesDisabled(async (c) => {
  const d = c.firestore();
  await setDoc(doc(d,'clubs/gvbl'), { name:'GVBL', slug:'gvbl', createdBy:'ga', archiveSheetId:'SHEET1', activeTournamentId:'t1' });
  await setDoc(doc(d,'slugs/gvbl'), { clubId:'gvbl' });
  await setDoc(doc(d,'clubs/gvbl/members/ga'), { uid:'ga', email:'gvbladmin@example.com', role:'admin' });
  await setDoc(doc(d,'clubs/gvbl/members/gs'), { uid:'gs', email:'gvblscorer@example.com', role:'scorer' });
  await setDoc(doc(d,'clubs/gvbl/tournaments/t1'), TOURN);
  await setDoc(doc(d,'clubs/gvbl/archive/snapshot'), { masterList: [] });
  await setDoc(doc(d,'clubs/gvbl/players/p1'), { name:'Priya', nameLower:'priya', position:'Libero' });
  await setDoc(doc(d,'clubs/gvbl/playerContacts/p1'), { email:'priya@example.com' });
  await setDoc(doc(d,'clubs/gvbl/consentRequests/tokpend'), { token:'tokpend', playerId:'p1', playerName:'Priya', status:'pending' });
  await setDoc(doc(d,'clubs/gvbl/consentRequests/toksign'), { token:'toksign', playerId:'p1', playerName:'Priya', status:'signed' });
  await setDoc(doc(d,'clubs/gvbl/consents/toksign'), { token:'toksign', playerId:'p1', dateOfBirth:'2012-01-01', guardianEmail:'r@d.com', waiverText:'…', waiverVersion:'2026-08-21' });
  await setDoc(doc(d,'clubs/gvbl/invites/invited@example.com'), { email:'invited@example.com', role:'scorer' });
  await setDoc(doc(d,'users/ga'), { email:'gvbladmin@example.com', displayName:'G Admin' });
  // A second, unrelated club
  await setDoc(doc(d,'clubs/other'), { name:'Other', slug:'other', createdBy:'zz' });
  await setDoc(doc(d,'clubs/other/members/zz'), { uid:'zz', email:'z@example.com', role:'admin' });
  await setDoc(doc(d,'clubs/other/tournaments/t9'), TOURN);
  await setDoc(doc(d,'clubs/other/players/op1'), { name:'Sam', nameLower:'sam' });
  await setDoc(doc(d,'clubs/other/playerContacts/op1'), { email:'sam@example.com' });
  await setDoc(doc(d,'clubs/other/consentRequests/otok'), { token:'otok', playerId:'op1', status:'pending' });
});

console.log('\n--- users/{uid}: the sign-in profile upsert ---');
const PROFILE = { email:'gvbladmin@example.com', displayName:'G Admin', photoURL:null, lastSeenAt:serverTimestamp() };
await t('user upserts their own profile',  ()=>assertSucceeds(setDoc(doc(gAdmin,'users/ga'), PROFILE, { merge:true })));
await t('user CANNOT write someone elses profile', ()=>assertFails(setDoc(doc(outsid,'users/ga'), PROFILE, { merge:true })));
await t('signed out CANNOT write a profile', ()=>assertFails(setDoc(doc(anon,'users/ga'), PROFILE, { merge:true })));
await t('user reads their own profile',    ()=>assertSucceeds(getDoc(doc(gAdmin,'users/ga'))));
await t('user CANNOT read someone elses profile', ()=>assertFails(getDoc(doc(outsid,'users/ga'))));
await t('super admin reads any profile',   ()=>assertSucceeds(getDoc(doc(superA,'users/ga'))));

console.log('\n--- public scoreboard stays public ---');
await t('anyone reads a club',            ()=>assertSucceeds(getDoc(doc(anon,'clubs/gvbl'))));
await t('anyone reads a tournament',      ()=>assertSucceeds(getDoc(doc(anon,'clubs/gvbl/tournaments/t1'))));
await t('anyone reads the archive',       ()=>assertSucceeds(getDoc(doc(anon,'clubs/gvbl/archive/snapshot'))));
await t('member emails are NOT public',   ()=>assertFails(getDoc(doc(anon,'clubs/gvbl/members/ga'))));
await t('outsider cannot read members',   ()=>assertFails(getDoc(doc(outsid,'clubs/gvbl/members/ga'))));
await t('outsider cannot read invites',   ()=>assertFails(getDoc(doc(outsid,'clubs/gvbl/invites/invited@example.com'))));

console.log('\n--- cross-club isolation (the whole point) ---');
await t('gvbl admin CANNOT write other club tournament', ()=>assertFails(updateDoc(doc(gAdmin,'clubs/other/tournaments/t9'), { teams:['X'] })));
await t('gvbl admin CANNOT score in other club',         ()=>assertFails(updateDoc(doc(gAdmin,'clubs/other/tournaments/t9'), { scores:[] })));
await t('gvbl admin CANNOT edit other club doc',         ()=>assertFails(updateDoc(doc(gAdmin,'clubs/other'), { name:'Hijacked' })));
await t('gvbl admin CANNOT invite into other club',      ()=>assertFails(setDoc(doc(gAdmin,'clubs/other/invites/x@example.com'), { email:'x@example.com', role:'admin' })));
await t('gvbl admin CANNOT read other club members',     ()=>assertFails(getDoc(doc(gAdmin,'clubs/other/members/zz'))));

console.log('\n--- club admin within their own club ---');
await t('admin edits teams',              ()=>assertSucceeds(updateDoc(doc(gAdmin,'clubs/gvbl/tournaments/t1'), { teams:['A','B'] })));
await t('admin creates a tournament',     ()=>assertSucceeds(setDoc(doc(gAdmin,'clubs/gvbl/tournaments/t2'), TOURN)));
await t('admin deletes a tournament',     ()=>assertSucceeds(deleteDoc(doc(gAdmin,'clubs/gvbl/tournaments/t2'))));
await t('admin sets active tournament',   ()=>assertSucceeds(updateDoc(doc(gAdmin,'clubs/gvbl'), { activeTournamentId:'t1' })));
await t('admin writes the archive',       ()=>assertSucceeds(setDoc(doc(gAdmin,'clubs/gvbl/archive/snapshot'), { masterList:[1] })));
await t('admin invites a scorer',         ()=>assertSucceeds(setDoc(doc(gAdmin,'clubs/gvbl/invites/new@example.com'), { email:'new@example.com', role:'scorer' })));
await t('admin CANNOT delete the club',   ()=>assertFails(deleteDoc(doc(gAdmin,'clubs/gvbl'))));

console.log('\n--- scorer is still confined to score fields ---');
await t('scorer writes scores',           ()=>assertSucceeds(updateDoc(doc(gScore,'clubs/gvbl/tournaments/t1'), { scores:[{game:'G1'}] })));
await t('scorer writes finalsMatches',    ()=>assertSucceeds(updateDoc(doc(gScore,'clubs/gvbl/tournaments/t1'), { finalsMatches:[] })));
await t('scorer CANNOT edit teams',       ()=>assertFails(updateDoc(doc(gScore,'clubs/gvbl/tournaments/t1'), { teams:['Hacked'] })));
await t('scorer CANNOT smuggle a field',  ()=>assertFails(updateDoc(doc(gScore,'clubs/gvbl/tournaments/t1'), { scores:[], teams:['Hacked'] })));
await t('scorer CANNOT set active tournament', ()=>assertFails(updateDoc(doc(gScore,'clubs/gvbl'), { activeTournamentId:'zz' })));
await t('scorer CANNOT write the archive',()=>assertFails(setDoc(doc(gScore,'clubs/gvbl/archive/snapshot'), { masterList:[] })));
await t('scorer CANNOT invite',           ()=>assertFails(setDoc(doc(gScore,'clubs/gvbl/invites/x@example.com'), { email:'x@example.com', role:'scorer' })));
await t('scorer CANNOT promote themselves',()=>assertFails(updateDoc(doc(gScore,'clubs/gvbl/members/gs'), { role:'admin' })));

console.log('\n--- outsiders cannot let themselves in ---');
await t('outsider CANNOT self-create membership', ()=>assertFails(setDoc(doc(outsid,'clubs/gvbl/members/out'), { uid:'out', email:'outsider@example.com', role:'scorer' })));
await t('outsider CANNOT score',          ()=>assertFails(updateDoc(doc(outsid,'clubs/gvbl/tournaments/t1'), { scores:[] })));

console.log('\n--- claiming an invite ---');
await t('invitee claims at the invited role', ()=>assertSucceeds(setDoc(doc(invited,'clubs/gvbl/members/iv'), { uid:'iv', email:'invited@example.com', role:'scorer' })));
await env.withSecurityRulesDisabled(async c => { await deleteDoc(doc(c.firestore(),'clubs/gvbl/members/iv')); });
await t('invitee CANNOT upgrade to admin while claiming', ()=>assertFails(setDoc(doc(invited,'clubs/gvbl/members/iv'), { uid:'iv', email:'invited@example.com', role:'admin' })));
await t('unverified email CANNOT claim',  ()=>assertFails(setDoc(doc(unver,'clubs/gvbl/members/uv'), { uid:'uv', email:'invited@example.com', role:'scorer' })));
await t('cannot claim someone else\'s invite', ()=>assertFails(setDoc(doc(outsid,'clubs/gvbl/members/out'), { uid:'out', email:'invited@example.com', role:'scorer' })));
await t('invitee may delete their own invite', ()=>assertSucceeds(deleteDoc(doc(invited,'clubs/gvbl/invites/invited@example.com'))));

console.log('\n--- creating a club (batch: club + slug + founding admin) ---');
const mk = async (d, clubId, slug, uid) => { const b = writeBatch(d);
  b.set(doc(d,`clubs/${clubId}`), { name:'New', slug, createdBy:uid });
  b.set(doc(d,`slugs/${slug}`),   { clubId });
  b.set(doc(d,`clubs/${clubId}/members/${uid}`), { uid, email:'outsider@example.com', role:'admin' });
  return b.commit(); };
await t('a signed-in stranger may create their own club', ()=>assertSucceeds(mk(outsid,'newclub','newslug','out')));
await t('cannot squat an existing slug',  ()=>assertFails(mk(outsid,'squat','gvbl','out')));
await t('cannot create a club owned by someone else', ()=>assertFails((async()=>{ const b=writeBatch(outsid);
  b.set(doc(outsid,'clubs/fake'), { name:'F', slug:'fakeslug', createdBy:'someone-else' });
  b.set(doc(outsid,'slugs/fakeslug'), { clubId:'fake' });
  return b.commit(); })()));
await t('cannot self-admin an existing club', ()=>assertFails(setDoc(doc(outsid,'clubs/gvbl/members/out'), { uid:'out', email:'outsider@example.com', role:'admin' })));
await t('signed out cannot create a club', ()=>assertFails(mk(anon,'anonclub','anonslug','nobody')));

console.log('\n--- super admin reaches everything ---');
await t('super edits any club tournament', ()=>assertSucceeds(updateDoc(doc(superA,'clubs/other/tournaments/t9'), { teams:['S'] })));
await t('super reads any members',        ()=>assertSucceeds(getDoc(doc(superA,'clubs/other/members/zz'))));
await t('super deletes a club',           ()=>assertSucceeds(deleteDoc(doc(superA,'clubs/other'))));

console.log('\n--- collection-group queries used by the UI ---');
await t('my clubs: collectionGroup members where uid==me', ()=>assertSucceeds(getDocs(query(collectionGroup(gAdmin,'members'), where('uid','==','ga')))));
await t('cannot list other peoples memberships', ()=>assertFails(getDocs(query(collectionGroup(gAdmin,'members'), where('uid','==','gs')))));
await t('my invites: collectionGroup invites where email==mine', ()=>assertSucceeds(getDocs(query(collectionGroup(invited,'invites'), where('email','==','invited@example.com')))));
await t('cannot list other peoples invites', ()=>assertFails(getDocs(query(collectionGroup(outsid,'invites'), where('email','==','invited@example.com')))));


console.log('\n--- legacy paths: readable by super admin only, never writable ---');
await env.withSecurityRulesDisabled(async (c) => {
  const d = c.firestore();
  await setDoc(doc(d,'tournaments/legacy1'), { name:'Old Summer', scores:[] });
  await setDoc(doc(d,'settings/app'), { activeTournamentId:'legacy1' });
  await setDoc(doc(d,'settings/archiveSnapshot'), { masterList:[] });
});
await t('super reads a legacy tournament (migration source)', ()=>assertSucceeds(getDoc(doc(superA,'tournaments/legacy1'))));
await t('super reads legacy settings/app',                    ()=>assertSucceeds(getDoc(doc(superA,'settings/app'))));
await t('super reads the legacy archive snapshot',            ()=>assertSucceeds(getDoc(doc(superA,'settings/archiveSnapshot'))));
await t('a club admin CANNOT read legacy data',               ()=>assertFails(getDoc(doc(gAdmin,'tournaments/legacy1'))));
await t('the public CANNOT read legacy data any more',        ()=>assertFails(getDoc(doc(anon,'tournaments/legacy1'))));
await t('super CANNOT write a legacy tournament',             ()=>assertFails(updateDoc(doc(superA,'tournaments/legacy1'), { name:'x' })));
await t('super CANNOT write legacy settings',                 ()=>assertFails(updateDoc(doc(superA,'settings/app'), { activeTournamentId:'x' })));
await t('super CANNOT delete a legacy tournament',            ()=>assertFails(deleteDoc(doc(superA,'tournaments/legacy1'))));


console.log('\n--- archiveSheetId is operator-only (the Claude-billed fetch-proxy lever) ---');
await t('club admin may still rename their club',
        ()=>assertSucceeds(updateDoc(doc(gAdmin,'clubs/gvbl'), { name:'GVBL Renamed' })));
await t('club admin may still set the active tournament',
        ()=>assertSucceeds(updateDoc(doc(gAdmin,'clubs/gvbl'), { activeTournamentId:'t1' })));
await t('club admin CANNOT point their club at another spreadsheet',
        ()=>assertFails(updateDoc(doc(gAdmin,'clubs/gvbl'), { archiveSheetId:'ATTACKER-SHEET' })));
await t('club admin CANNOT smuggle archiveSheetId in beside a legal field',
        ()=>assertFails(updateDoc(doc(gAdmin,'clubs/gvbl'), { name:'x', archiveSheetId:'ATTACKER-SHEET' })));
await t('club admin CANNOT reassign their club slug',
        ()=>assertFails(updateDoc(doc(gAdmin,'clubs/gvbl'), { slug:'stolen' })));
await t('club admin CANNOT rewrite createdBy',
        ()=>assertFails(updateDoc(doc(gAdmin,'clubs/gvbl'), { createdBy:'someone-else' })));
await t('super admin CAN attach a spreadsheet',
        ()=>assertSucceeds(updateDoc(doc(superA,'clubs/gvbl'), { archiveSheetId:'SHEET-OK' })));
// The full attack path from the review: create your own club, then try to attach a sheet.
await t('a stranger who created their own club still cannot attach a spreadsheet', async () => {
  const b = writeBatch(outsid);
  b.set(doc(outsid,'clubs/proxyclub'), { name:'P', slug:'proxyslug', createdBy:'out' });
  b.set(doc(outsid,'slugs/proxyslug'), { clubId:'proxyclub' });
  b.set(doc(outsid,'clubs/proxyclub/members/out'), { uid:'out', email:'outsider@example.com', role:'admin' });
  await assertSucceeds(b.commit());
  await assertFails(updateDoc(doc(outsid,'clubs/proxyclub'), { archiveSheetId:'ANY-PUBLIC-SHEET' }));
});


console.log('\n--- scoring-access requests ---');
await env.withSecurityRulesDisabled(async (c) => {
  await setDoc(doc(c.firestore(),'clubs/gvbl/requests/out'),
    { uid:'out', email:'outsider@example.com', displayName:'Outsider' });
});

await t('a signed-in stranger may ask for access, for themselves',
  ()=>assertSucceeds(setDoc(doc(outsid,'clubs/gvbl/requests/out'),
    { uid:'out', email:'outsider@example.com' })));
await t('...but CANNOT file a request in someone else\'s name',
  ()=>assertFails(setDoc(doc(outsid,'clubs/gvbl/requests/gs'),
    { uid:'gs', email:'gvblscorer@example.com' })));
await t('...and CANNOT claim an address that is not theirs',
  ()=>assertFails(setDoc(doc(outsid,'clubs/gvbl/requests/out'),
    { uid:'out', email:'someone.else@example.com' })));
await t('an unverified account cannot request',
  ()=>assertFails(setDoc(doc(unver,'clubs/gvbl/requests/uv'), { uid:'uv', email:'invited@example.com' })));
await t('signed out cannot request',
  ()=>assertFails(setDoc(doc(anon,'clubs/gvbl/requests/x'), { uid:'x', email:'x@example.com' })));

await t('the requester can read their own request', ()=>assertSucceeds(getDoc(doc(outsid,'clubs/gvbl/requests/out'))));
await t('a club admin can read requests',            ()=>assertSucceeds(getDoc(doc(gAdmin,'clubs/gvbl/requests/out'))));
await t('a scorer CANNOT read requests (they are email addresses)',
  ()=>assertFails(getDoc(doc(gScore,'clubs/gvbl/requests/out'))));
await t('the public CANNOT read requests',           ()=>assertFails(getDoc(doc(anon,'clubs/gvbl/requests/out'))));
await t('an admin of ANOTHER club cannot read them', ()=>assertFails(getDoc(doc(ctx('zz','z@example.com'),'clubs/gvbl/requests/out'))));

console.log('\n--- approving a request ---');
await t('an admin may add a member who actually asked', async()=>{
  const b = writeBatch(gAdmin);
  b.set(doc(gAdmin,'clubs/gvbl/members/out'), { uid:'out', email:'outsider@example.com', role:'scorer' });
  b.delete(doc(gAdmin,'clubs/gvbl/requests/out'));
  await assertSucceeds(b.commit());
});
await env.withSecurityRulesDisabled(async (c) => {
  await deleteDoc(doc(c.firestore(),'clubs/gvbl/members/out'));
  await setDoc(doc(c.firestore(),'clubs/gvbl/requests/out'), { uid:'out', email:'outsider@example.com' });
});
await t('an admin may approve as admin if they choose',
  ()=>assertSucceeds(setDoc(doc(gAdmin,'clubs/gvbl/members/out'), { uid:'out', email:'outsider@example.com', role:'admin' })));
await env.withSecurityRulesDisabled(async (c) => { await deleteDoc(doc(c.firestore(),'clubs/gvbl/members/out')); });

await t('an admin CANNOT invent a role',
  ()=>assertFails(setDoc(doc(gAdmin,'clubs/gvbl/members/out'), { uid:'out', email:'outsider@example.com', role:'owner' })));
// The whole point: the request document is the consent.
await t('an admin CANNOT add somebody who never asked',
  ()=>assertFails(setDoc(doc(gAdmin,'clubs/gvbl/members/nobody'), { uid:'nobody', email:'nobody@example.com', role:'scorer' })));
await t('a scorer CANNOT approve a request',
  ()=>assertFails(setDoc(doc(gScore,'clubs/gvbl/members/out'), { uid:'out', email:'outsider@example.com', role:'scorer' })));
await t('an admin CANNOT approve a request into ANOTHER club',
  ()=>assertFails(setDoc(doc(gAdmin,'clubs/other/members/out'), { uid:'out', email:'outsider@example.com', role:'scorer' })));
await t('a requester CANNOT approve themselves',
  ()=>assertFails(setDoc(doc(outsid,'clubs/gvbl/members/out'), { uid:'out', email:'outsider@example.com', role:'scorer' })));
await t('the requester may withdraw their own request',
  ()=>assertSucceeds(deleteDoc(doc(outsid,'clubs/gvbl/requests/out'))));


console.log('\n--- the player database: a public roster with private contacts ---');
const PLAYER  = { name:'Ana', nameLower:'ana', position:'Setter' };
const CONTACT = { email:'ana@example.com' };
// The roster is scoreboard content, so it is public like the rest of the scoreboard.
await t('anyone reads a player',                 ()=>assertSucceeds(getDoc(doc(anon,'clubs/gvbl/players/p1'))));
// The whole reason for the second collection: an address book must not be world-readable.
await t('player emails are NOT public',          ()=>assertFails(getDoc(doc(anon,'clubs/gvbl/playerContacts/p1'))));
await t('outsider CANNOT read player emails',    ()=>assertFails(getDoc(doc(outsid,'clubs/gvbl/playerContacts/p1'))));
// Admin-only: contact rows carry phones too, and nothing a scorer does needs them.
await t('scorer CANNOT read player contacts',    ()=>assertFails(getDoc(doc(gScore,'clubs/gvbl/playerContacts/p1'))));
await t('scorer CANNOT list player contacts',    ()=>assertFails(getDocs(collection(gScore,'clubs/gvbl/playerContacts'))));
await t('admin lists player contacts',           ()=>assertSucceeds(getDocs(collection(gAdmin,'clubs/gvbl/playerContacts'))));
await t('admin reads player emails',             ()=>assertSucceeds(getDoc(doc(gAdmin,'clubs/gvbl/playerContacts/p1'))));
await t('super admin reads player emails',       ()=>assertSucceeds(getDoc(doc(superA,'clubs/gvbl/playerContacts/p1'))));

await t('admin adds a player',                   ()=>assertSucceeds(setDoc(doc(gAdmin,'clubs/gvbl/players/p2'), PLAYER)));
await t('admin writes a player contact',         ()=>assertSucceeds(setDoc(doc(gAdmin,'clubs/gvbl/playerContacts/p2'), CONTACT)));
await t('admin deletes a player contact',        ()=>assertSucceeds(deleteDoc(doc(gAdmin,'clubs/gvbl/playerContacts/p2'))));
await t('admin deletes a player',                ()=>assertSucceeds(deleteDoc(doc(gAdmin,'clubs/gvbl/players/p2'))));
// Rosters are admin work, not scoring: a scorer may not rewrite who played.
await t('scorer CANNOT add a player',            ()=>assertFails(setDoc(doc(gScore,'clubs/gvbl/players/p3'), PLAYER)));
await t('scorer CANNOT edit a player',           ()=>assertFails(updateDoc(doc(gScore,'clubs/gvbl/players/p1'), { name:'Hacked' })));
await t('scorer CANNOT write a player contact',  ()=>assertFails(setDoc(doc(gScore,'clubs/gvbl/playerContacts/p1'), CONTACT)));
await t('signed out CANNOT add a player',        ()=>assertFails(setDoc(doc(anon,'clubs/gvbl/players/p3'), PLAYER)));
await t('outsider CANNOT add a player',          ()=>assertFails(setDoc(doc(outsid,'clubs/gvbl/players/p3'), PLAYER)));

// Same isolation as everything else under a club — a roster is club data too.
await t('gvbl admin CANNOT add to other club players',   ()=>assertFails(setDoc(doc(gAdmin,'clubs/other/players/op2'), PLAYER)));
await t('gvbl admin CANNOT read other club contacts',    ()=>assertFails(getDoc(doc(gAdmin,'clubs/other/playerContacts/op1'))));
await t('gvbl scorer CANNOT read other club contacts',   ()=>assertFails(getDoc(doc(gScore,'clubs/other/playerContacts/op1'))));

// `rosters` rides on the tournament document, so it is the scorer field list that keeps
// it admin-only. This is the test that fails if someone widens scorerFieldsOnly().
const ROSTERS = [{ team:'Black', playerIds:['p1'] }];
// The scorer's attempts write a DIFFERENT value on purpose. affectedKeys() reports what
// actually changed, so re-writing the value the admin just stored is not an affected key
// at all and sails through hasOnly() — a test that reused ROSTERS here would report a
// pass for a write that never tested the rule.
const ROSTERS2 = [{ team:'Black', playerIds:['p1','p2'] }];
await t('admin writes tournament rosters',       ()=>assertSucceeds(updateDoc(doc(gAdmin,'clubs/gvbl/tournaments/t1'), { rosters:ROSTERS })));
await t('scorer CANNOT write tournament rosters',()=>assertFails(updateDoc(doc(gScore,'clubs/gvbl/tournaments/t1'), { rosters:ROSTERS2 })));
await t('scorer CANNOT smuggle rosters with scores', ()=>assertFails(updateDoc(doc(gScore,'clubs/gvbl/tournaments/t1'), { scores:[{game:'G2'}], rosters:ROSTERS2 })));
await t('anyone reads tournament rosters',       ()=>assertSucceeds(getDoc(doc(anon,'clubs/gvbl/tournaments/t1'))));



console.log('\n--- per-tournament scoring settings ---');
const SCORING = { pool:{ pointsToWin:25, cap:27, deciderPointsToWin:15, deciderCap:17 },
                  finals:{ pointsToWin:25, cap:28, deciderPointsToWin:15, deciderCap:15 } };
// Format is admin territory: a scorer changing what a set is played to would rewrite the
// standings of games already finished under the old numbers.
await t('admin sets the scoring format',        ()=>assertSucceeds(updateDoc(doc(gAdmin,'clubs/gvbl/tournaments/t1'), { scoring:SCORING })));
await t('admin sets knockout set count',        ()=>assertSucceeds(updateDoc(doc(gAdmin,'clubs/gvbl/tournaments/t1'), { finalsSetsPerMatch:5 })));
await t('scorer CANNOT change the scoring format', ()=>assertFails(updateDoc(doc(gScore,'clubs/gvbl/tournaments/t1'), { scoring:{ ...SCORING, pool:{ ...SCORING.pool, pointsToWin:11 } } })));
await t('scorer CANNOT change knockout set count',()=>assertFails(updateDoc(doc(gScore,'clubs/gvbl/tournaments/t1'), { finalsSetsPerMatch:3 })));
// A DIFFERENT value on purpose. Passing SCORING here — the value the admin just wrote —
// affects no keys and sails through hasOnly(), so the test would pass without ever
// exercising the rule. That is the same trap the rosters tests document above; it caught
// this one too.
const SCORING2 = { ...SCORING, pool:{ ...SCORING.pool, pointsToWin:11, cap:13 } };
await t('scorer CANNOT smuggle scoring with scores',()=>assertFails(updateDoc(doc(gScore,'clubs/gvbl/tournaments/t1'), { scores:[{game:'G7'}], scoring:SCORING2 })));
// But finishing a set IS scoring: the flag lives inside `scores`, which is theirs.
await t('scorer CAN mark a set finished',       ()=>assertSucceeds(updateDoc(doc(gScore,'clubs/gvbl/tournaments/t1'), { scores:[{ game:'G1', sets:[{ team1:21, team2:16, done:true }] }] })));
await t('anyone reads the scoring format',      ()=>assertSucceeds(getDoc(doc(anon,'clubs/gvbl/tournaments/t1'))));

console.log('\n--- participation waivers: an anonymous signer, holding one link ---');
const SIGNATURE = { token:'tokpend', playerId:'p1', participantName:'Priya',
  dateOfBirth:'2012-01-01', signedName:'Rosa', guardianEmail:'r@d.com',
  waiverText:'the full agreement as displayed', waiverVersion:'2026-08-21' };

// The link IS the authorisation. Someone who was sent it can read the request and sign.
await t('anyone holding the link reads the request',   ()=>assertSucceeds(getDoc(doc(anon,'clubs/gvbl/consentRequests/tokpend'))));
await t('a signed-out visitor CAN sign the waiver',    ()=>assertSucceeds(setDoc(doc(anon,'clubs/gvbl/consents/tokpend'), SIGNATURE)));
// ...but the collection must not be enumerable, or every outstanding link is harvestable.
await t('the public CANNOT list consent requests',     ()=>assertFails(getDocs(query(collection(anon,'clubs/gvbl/consentRequests')))));
await t('an admin CAN list consent requests',          ()=>assertSucceeds(getDocs(query(collection(gAdmin,'clubs/gvbl/consentRequests')))));

// The signature holds a date of birth and a guardian's address: the most sensitive data
// here. The person who wrote it must not be able to read it back afterwards.
await t('the signer CANNOT read the signature back',   ()=>assertFails(getDoc(doc(anon,'clubs/gvbl/consents/toksign'))));
await t('an outsider CANNOT read a signature',         ()=>assertFails(getDoc(doc(outsid,'clubs/gvbl/consents/toksign'))));
await t('a club scorer reads signatures',              ()=>assertSucceeds(getDoc(doc(gScore,'clubs/gvbl/consents/toksign'))));
await t('a club admin reads signatures',               ()=>assertSucceeds(getDoc(doc(gAdmin,'clubs/gvbl/consents/toksign'))));

// A signed waiver is a record of what someone agreed to. Nobody edits it, ever.
await t('an admin CANNOT edit a signature',            ()=>assertFails(updateDoc(doc(gAdmin,'clubs/gvbl/consents/toksign'), { signedName:'Someone else' })));
await t('a super admin CANNOT edit a signature',       ()=>assertFails(updateDoc(doc(superA,'clubs/gvbl/consents/toksign'), { signedName:'Someone else' })));
await t('the public CANNOT overwrite a signature',     ()=>assertFails(setDoc(doc(anon,'clubs/gvbl/consents/toksign'), SIGNATURE)));
await t('an admin may withdraw (delete) a signature',  ()=>assertSucceeds(deleteDoc(doc(gAdmin,'clubs/gvbl/consents/tokpend'))));

// No link, no signature: a signature cannot be manufactured out of nothing.
await t('CANNOT sign without a matching request',      ()=>assertFails(setDoc(doc(anon,'clubs/gvbl/consents/madeup'), { ...SIGNATURE, token:'madeup' })));
await t('CANNOT sign against an already-signed request',()=>assertFails(setDoc(doc(anon,'clubs/gvbl/consents/toksign2'), { ...SIGNATURE, token:'toksign2' })));

// The one-way flip out of 'pending' is what stops a leaked link being re-used.
await t('the signer may flip the request to signed',   ()=>assertSucceeds(updateDoc(doc(anon,'clubs/gvbl/consentRequests/tokpend'), { status:'signed', signedAt:new Date() })));
await t('...and CANNOT reset it to pending afterwards',()=>assertFails(updateDoc(doc(anon,'clubs/gvbl/consentRequests/tokpend'), { status:'pending' })));
await t('the signer CANNOT rewrite who the link is for',()=>assertFails(updateDoc(doc(anon,'clubs/gvbl/consentRequests/toksign'), { playerId:'p9' })));
await t('the public CANNOT create a consent request',  ()=>assertFails(setDoc(doc(anon,'clubs/gvbl/consentRequests/mine'), { token:'mine', playerId:'p1', status:'pending' })));
await t('a scorer CANNOT create a consent request',    ()=>assertFails(setDoc(doc(gScore,'clubs/gvbl/consentRequests/mine'), { token:'mine', playerId:'p1', status:'pending' })));
await t('an admin creates a consent request',          ()=>assertSucceeds(setDoc(doc(gAdmin,'clubs/gvbl/consentRequests/mine'), { token:'mine', playerId:'p1', status:'pending' })));

// Cross-club, as everywhere else.
// The app signs with a writeBatch: the signature and the status flip go together, or
// neither does. Batched writes are evaluated against PRE-batch state, which is the exact
// thing that has caught this codebase before (see the getAfter() notes in the rules), so
// the batch is tested as a batch rather than inferred from the two halves passing alone.
await t('the real signing batch (write + flip) is allowed', async () => {
  await env.withSecurityRulesDisabled(async (c) => {
    await setDoc(doc(c.firestore(),'clubs/gvbl/consentRequests/batchtok'),
      { token:'batchtok', playerId:'p1', playerName:'Priya', status:'pending' });
  });
  const b = writeBatch(anon);
  b.set(doc(anon,'clubs/gvbl/consents/batchtok'), { ...SIGNATURE, token:'batchtok' });
  b.update(doc(anon,'clubs/gvbl/consentRequests/batchtok'), { status:'signed', signedAt:new Date() });
  await assertSucceeds(b.commit());
});
await t('...and the same batch a second time is refused', async () => {
  const b = writeBatch(anon);
  b.set(doc(anon,'clubs/gvbl/consents/batchtok'), { ...SIGNATURE, token:'batchtok' });
  b.update(doc(anon,'clubs/gvbl/consentRequests/batchtok'), { status:'signed', signedAt:new Date() });
  await assertFails(b.commit());
});

await t('gvbl admin CANNOT read other club signatures',()=>assertFails(getDoc(doc(gAdmin,'clubs/other/consents/otok'))));
await t('gvbl admin CANNOT issue a link in other club',()=>assertFails(setDoc(doc(gAdmin,'clubs/other/consentRequests/x'), { token:'x', playerId:'op1', status:'pending' })));

console.log('\n--- community profiles/{uid} ---');
const PUB_PROFILE = {
  displayName: 'Alex Court',
  displayNameLower: 'alex court',
  photoURL: null,
  bio: 'OH · Boston',
  positions: ['Outside Hitter'],
  skillLevel: 'intermediate',
  city: 'Boston',
  state: 'MA',
  availability: 'Weeknights',
  lookingForPickup: true,
  isPublic: true,
};
const PRIV_PROFILE = { ...PUB_PROFILE, isPublic: false, displayName: 'Hidden', displayNameLower: 'hidden' };

await t('signed-in user creates own public profile', () =>
  assertSucceeds(setDoc(doc(outsid, 'profiles/out'), PUB_PROFILE)));
await t('anon reads a public profile', () =>
  assertSucceeds(getDoc(doc(anon, 'profiles/out'))));
await t('user CANNOT write someone elses profile', () =>
  assertFails(setDoc(doc(gAdmin, 'profiles/out'), PUB_PROFILE)));
await t('profile with email field is refused', () =>
  assertFails(setDoc(doc(gScore, 'profiles/gs'), { ...PUB_PROFILE, email: 'x@y.com' })));
await t('profile with non-NE state is refused', () =>
  assertFails(setDoc(doc(gScore, 'profiles/gs'), { ...PUB_PROFILE, state: 'CA' })));

await env.withSecurityRulesDisabled(async (c) => {
  await setDoc(doc(c.firestore(), 'profiles/ga'), PRIV_PROFILE);
});
await t('anon CANNOT read a private profile', () =>
  assertFails(getDoc(doc(anon, 'profiles/ga'))));
await t('owner CAN read their private profile', () =>
  assertSucceeds(getDoc(doc(gAdmin, 'profiles/ga'))));

console.log('\n--- community events + rsvps ---');
const EVENT = {
  title: 'Thursday open gym',
  description: 'Bring water',
  venueName: 'MIT Open Rec',
  address: '',
  city: 'Cambridge',
  state: 'MA',
  format: 'indoor',
  skillLevel: 'open',
  cost: 'Free',
  capacity: 24,
  source: 'user',
  sourceUrl: null,
  sourceKey: null,
  hostUid: 'out',
  hostName: 'Alex',
  status: 'scheduled',
  timezone: 'America/New_York',
  startsAt: new Date('2030-06-01T23:00:00Z'),
  endsAt: new Date('2030-06-02T01:00:00Z'),
};

await t('signed-in user creates an event they host', () =>
  assertSucceeds(setDoc(doc(outsid, 'events/e1'), EVENT)));
await t('anon reads events', () =>
  assertSucceeds(getDoc(doc(anon, 'events/e1'))));
await t('non-host CANNOT update event', () =>
  assertFails(updateDoc(doc(gAdmin, 'events/e1'), { title: 'Hijack' })));
await t('host updates their event', () =>
  assertSucceeds(updateDoc(doc(outsid, 'events/e1'), { title: 'Thursday open gym+' })));
await t('user RSVPs as themselves', () =>
  assertSucceeds(setDoc(doc(gScore, 'events/e1/rsvps/gs'), {
    status: 'going',
    displayName: 'Scorer',
  })));
await t('user CANNOT RSVP as someone else', () =>
  assertFails(setDoc(doc(gScore, 'events/e1/rsvps/ga'), {
    status: 'going',
    displayName: 'Nope',
  })));
await t('anon reads RSVPs', () =>
  assertSucceeds(getDoc(doc(anon, 'events/e1/rsvps/gs'))));
await t('outsider CANNOT write ingestSources', () =>
  assertFails(setDoc(doc(outsid, 'ingestSources/s1'), {
    name: 'x', url: 'https://example.com', type: 'ical', enabled: true, state: 'MA',
  })));
await t('super admin writes ingestSources', () =>
  assertSucceeds(setDoc(doc(superA, 'ingestSources/s1'), {
    name: 'x', url: 'https://example.com', type: 'ical', enabled: true, state: 'MA',
  })));


console.log('\n--- club sessions: series, sessions, RSVPs, RSVP links ---');
// `lk` is a signed-in account linked (server-side, in production) to roster entry `pl`.
// `outsid` is signed in but linked to nothing. `pu` is someone else's roster entry.
const linked = ctx('lk','linked@example.com');
const SERIES = { type:'scrimmage', title:'Scrimmage', weekdays:[2], startTime:'19:15', durationMin:120,
  location:'Gym', timezone:'America/New_York', startDate:'2026-12-22', endDate:'', invite:'roster',
  invitedPlayerIds:[], reminderHours:24, active:true };
const SESSION = { seriesId:'sr1', occurrenceDate:'2026-12-22', type:'scrimmage', title:'Scrimmage',
  startsAt:new Date(Date.now() + 7 * 24 * 60 * 60 * 1000), durationMin:120, location:'Gym', status:'scheduled',
  cancelReason:'', edited:false, invitedPlayerIds:['pl','pu'], lightPlayerIds:[], darkPlayerIds:[],
  score:null, remindedAt:null };
const RSVP = (playerId, status='in', via='app') => ({ playerId, status, via, respondedAt:serverTimestamp() });
await env.withSecurityRulesDisabled(async (c) => {
  const d = c.firestore();
  await setDoc(doc(d,'clubs/gvbl/players/pl'), { name:'Lin', nameLower:'lin', uid:'lk' });
  await setDoc(doc(d,'clubs/gvbl/players/pu'), { name:'Uma', nameLower:'uma' });
  await setDoc(doc(d,'clubs/gvbl/series/sr1'), SERIES);
  await setDoc(doc(d,'clubs/gvbl/sessions/s1'), SESSION);
  await setDoc(doc(d,'clubs/gvbl/sessions/s1/rsvps/pu'), RSVP('pu','out','admin'));
  // Self-RSVP is limited to upcoming, scheduled sessions the player is invited to.
  await setDoc(doc(d,'clubs/gvbl/sessions/spast'), { ...SESSION, startsAt:new Date(Date.now() - 24 * 60 * 60 * 1000) });
  await setDoc(doc(d,'clubs/gvbl/sessions/spast/rsvps/pl'), { ...RSVP('pl','in'), uid:'lk' });
  await setDoc(doc(d,'clubs/gvbl/sessions/scanc'), { ...SESSION, status:'cancelled' });
  await setDoc(doc(d,'clubs/gvbl/sessions/scustom'), { ...SESSION, invite:'custom', invitedPlayerIds:['pu'] });
  await setDoc(doc(d,'clubs/gvbl/sessions/sroster'), { ...SESSION, invite:'roster', invitedPlayerIds:[] });
  await setDoc(doc(d,'clubs/gvbl/rsvpTokens/rtok'), { playerId:'pu' });
  await setDoc(doc(d,'clubs/other/series/osr'), SERIES);
  await setDoc(doc(d,'clubs/other/sessions/os1'), SESSION);
  await setDoc(doc(d,'clubs/other/rsvpTokens/otok'), { playerId:'op1' });
});

await t('anyone reads a series',               ()=>assertSucceeds(getDoc(doc(anon,'clubs/gvbl/series/sr1'))));
await t('anyone reads a session',              ()=>assertSucceeds(getDoc(doc(anon,'clubs/gvbl/sessions/s1'))));
await t('anyone lists sessions',               ()=>assertSucceeds(getDocs(collection(anon,'clubs/gvbl/sessions'))));
await t('anyone reads an rsvp',                ()=>assertSucceeds(getDoc(doc(anon,'clubs/gvbl/sessions/s1/rsvps/pu'))));
await t('anyone lists rsvps',                  ()=>assertSucceeds(getDocs(collection(anon,'clubs/gvbl/sessions/s1/rsvps'))));

await t('admin creates a series',              ()=>assertSucceeds(setDoc(doc(gAdmin,'clubs/gvbl/series/sr2'), SERIES)));
await t('admin edits a series',                ()=>assertSucceeds(updateDoc(doc(gAdmin,'clubs/gvbl/series/sr2'), { active:false })));
await t('admin deletes a series',              ()=>assertSucceeds(deleteDoc(doc(gAdmin,'clubs/gvbl/series/sr2'))));
await t('admin creates a session',             ()=>assertSucceeds(setDoc(doc(gAdmin,'clubs/gvbl/sessions/s2'), SESSION)));
await t('admin cancels a session',             ()=>assertSucceeds(updateDoc(doc(gAdmin,'clubs/gvbl/sessions/s2'), { status:'cancelled', cancelReason:'Gym closed' })));
await t('admin deletes a session',             ()=>assertSucceeds(deleteDoc(doc(gAdmin,'clubs/gvbl/sessions/s2'))));
await t('admin sets any player rsvp',          ()=>assertSucceeds(setDoc(doc(gAdmin,'clubs/gvbl/sessions/s1/rsvps/pu'), RSVP('pu','in','admin'))));
await t('admin deletes any player rsvp',       ()=>assertSucceeds(deleteDoc(doc(gAdmin,'clubs/gvbl/sessions/s1/rsvps/pu'))));

// As with tournament rosters, every scorer write below stores a value DIFFERENT from what
// is already there — an identical write affects no keys and would pass hasOnly() vacuously.
await t('scorer records a score',              ()=>assertSucceeds(updateDoc(doc(gScore,'clubs/gvbl/sessions/s1'), { score:{ light:25, dark:21 } })));
await t('scorer assigns light/dark',           ()=>assertSucceeds(updateDoc(doc(gScore,'clubs/gvbl/sessions/s1'), { lightPlayerIds:['pl'], darkPlayerIds:['pu'] })));
await t('scorer CANNOT change title',          ()=>assertFails(updateDoc(doc(gScore,'clubs/gvbl/sessions/s1'), { title:'Renamed' })));
await t('scorer CANNOT change startsAt',       ()=>assertFails(updateDoc(doc(gScore,'clubs/gvbl/sessions/s1'), { startsAt:new Date('2027-01-01T00:00:00Z') })));
await t('scorer CANNOT cancel a session',      ()=>assertFails(updateDoc(doc(gScore,'clubs/gvbl/sessions/s1'), { status:'cancelled' })));
await t('scorer CANNOT sneak a field in with the score',
  ()=>assertFails(updateDoc(doc(gScore,'clubs/gvbl/sessions/s1'), { score:{ light:1, dark:2 }, invitedPlayerIds:['pl'] })));
await t('scorer CANNOT create a session',      ()=>assertFails(setDoc(doc(gScore,'clubs/gvbl/sessions/s3'), SESSION)));
await t('scorer CANNOT delete a session',      ()=>assertFails(deleteDoc(doc(gScore,'clubs/gvbl/sessions/s1'))));
await t('scorer CANNOT write a series',        ()=>assertFails(setDoc(doc(gScore,'clubs/gvbl/series/sr3'), SERIES)));
await t('scorer CANNOT edit a series',         ()=>assertFails(updateDoc(doc(gScore,'clubs/gvbl/series/sr1'), { title:'Mine' })));
await t('scorer CANNOT set someone elses rsvp',()=>assertFails(setDoc(doc(gScore,'clubs/gvbl/sessions/s1/rsvps/pu'), RSVP('pu','out','admin'))));

await t('outsider CANNOT write a series',      ()=>assertFails(setDoc(doc(outsid,'clubs/gvbl/series/sr3'), SERIES)));
await t('outsider CANNOT score a session',     ()=>assertFails(updateDoc(doc(outsid,'clubs/gvbl/sessions/s1'), { score:{ light:0, dark:25 } })));
await t('signed out CANNOT score a session',   ()=>assertFails(updateDoc(doc(anon,'clubs/gvbl/sessions/s1'), { score:{ light:0, dark:25 } })));
await t('gvbl admin CANNOT write other club series',  ()=>assertFails(setDoc(doc(gAdmin,'clubs/other/series/x'), SERIES)));
await t('gvbl admin CANNOT edit other club session',  ()=>assertFails(updateDoc(doc(gAdmin,'clubs/other/sessions/os1'), { title:'Hijacked' })));
await t('gvbl scorer CANNOT score other club session',()=>assertFails(updateDoc(doc(gScore,'clubs/other/sessions/os1'), { score:{ light:9, dark:9 } })));
await t('gvbl admin CANNOT set other club rsvp',      ()=>assertFails(setDoc(doc(gAdmin,'clubs/other/sessions/os1/rsvps/op1'), RSVP('op1','in','admin'))));

await t('linked player says In for themselves', ()=>assertSucceeds(setDoc(doc(linked,'clubs/gvbl/sessions/s1/rsvps/pl'), RSVP('pl','in'))));
await t('linked player changes to Out',          ()=>assertSucceeds(setDoc(doc(linked,'clubs/gvbl/sessions/s1/rsvps/pl'), { ...RSVP('pl','out'), uid:'lk' })));
await t('linked player CANNOT stamp another uid',()=>assertFails(setDoc(doc(linked,'clubs/gvbl/sessions/s1/rsvps/pl'), { ...RSVP('pl','in'), uid:'ga' })));
await t('linked player CANNOT answer maybe',     ()=>assertFails(setDoc(doc(linked,'clubs/gvbl/sessions/s1/rsvps/pl'), RSVP('pl','maybe'))));
await t('linked player CANNOT claim via admin',  ()=>assertFails(setDoc(doc(linked,'clubs/gvbl/sessions/s1/rsvps/pl'), RSVP('pl','in','admin'))));
await t('linked player CANNOT mismatch playerId',()=>assertFails(setDoc(doc(linked,'clubs/gvbl/sessions/s1/rsvps/pl'), RSVP('pu','in'))));
await t('linked player CANNOT add stray fields', ()=>assertFails(setDoc(doc(linked,'clubs/gvbl/sessions/s1/rsvps/pl'), { ...RSVP('pl','in'), lightTeam:true })));
await t('linked player CANNOT answer for another player',
  ()=>assertFails(setDoc(doc(linked,'clubs/gvbl/sessions/s1/rsvps/pu'), RSVP('pu','in'))));
await t('linked player CANNOT answer in another club',
  ()=>assertFails(setDoc(doc(linked,'clubs/other/sessions/os1/rsvps/pl'), RSVP('pl','in'))));
await t('linked player CANNOT edit the session', ()=>assertFails(updateDoc(doc(linked,'clubs/gvbl/sessions/s1'), { score:{ light:3, dark:3 } })));
await t('linked player withdraws their rsvp',    ()=>assertSucceeds(deleteDoc(doc(linked,'clubs/gvbl/sessions/s1/rsvps/pl'))));
await t('linked player answers a whole-roster session',
  ()=>assertSucceeds(setDoc(doc(linked,'clubs/gvbl/sessions/sroster/rsvps/pl'), RSVP('pl','in'))));
await t('linked player CANNOT answer a past session',
  ()=>assertFails(setDoc(doc(linked,'clubs/gvbl/sessions/spast/rsvps/pl'), { ...RSVP('pl','out'), uid:'lk' })));
await t('linked player CANNOT withdraw from a past session',
  ()=>assertFails(deleteDoc(doc(linked,'clubs/gvbl/sessions/spast/rsvps/pl'))));
await t('linked player CANNOT answer a cancelled session',
  ()=>assertFails(setDoc(doc(linked,'clubs/gvbl/sessions/scanc/rsvps/pl'), RSVP('pl','in'))));
await t('linked player CANNOT join a custom list they are not on',
  ()=>assertFails(setDoc(doc(linked,'clubs/gvbl/sessions/scustom/rsvps/pl'), RSVP('pl','in'))));
await t('linked player CANNOT answer a session that does not exist',
  ()=>assertFails(setDoc(doc(linked,'clubs/gvbl/sessions/nope/rsvps/pl'), RSVP('pl','in'))));
await t('admin still corrects a past rsvp',
  ()=>assertSucceeds(setDoc(doc(gAdmin,'clubs/gvbl/sessions/spast/rsvps/pl'), RSVP('pl','out','admin'))));
await t('unlinked user CANNOT answer for a player with no uid',
  ()=>assertFails(setDoc(doc(outsid,'clubs/gvbl/sessions/s1/rsvps/pu'), RSVP('pu','in'))));
await t('unlinked user CANNOT answer for a linked player',
  ()=>assertFails(setDoc(doc(outsid,'clubs/gvbl/sessions/s1/rsvps/pl'), RSVP('pl','in'))));
await t('unlinked user CANNOT delete an rsvp',   ()=>assertFails(deleteDoc(doc(outsid,'clubs/gvbl/sessions/s1/rsvps/pu'))));
await t('signed out CANNOT answer',              ()=>assertFails(setDoc(doc(anon,'clubs/gvbl/sessions/s1/rsvps/pu'), RSVP('pu','in'))));

console.log('\n--- session spares, players needed and the waitlist flag ---');
// `ps` is a CLUB spare (isSpare:true) linked to account `sp`. Club spares are left out of
// "Whole roster", so they may self-answer only where a session lists them in `spareIds`
// (the rules mirror resolveInvite in src/sessionUtils.js). `pl` (account `lk`) is a
// regular with no isSpare field at all, like nearly every existing player doc.
const spare = ctx('sp','spare@example.com');
await env.withSecurityRulesDisabled(async (c) => {
  const d = c.firestore();
  await setDoc(doc(d,'clubs/gvbl/players/ps'), { name:'Sid', nameLower:'sid', uid:'sp', isSpare:true });
  await setDoc(doc(d,'clubs/gvbl/sessions/scustomsp'), { ...SESSION, invite:'custom', invitedPlayerIds:['pu'], spareIds:['ps'], playersNeeded:12 });
  await setDoc(doc(d,'clubs/gvbl/sessions/srostersp'), { ...SESSION, invite:'roster', invitedPlayerIds:[], spareIds:['ps'], playersNeeded:12 });
});
await t('listed spare says In on a custom session',
  ()=>assertSucceeds(setDoc(doc(spare,'clubs/gvbl/sessions/scustomsp/rsvps/ps'), RSVP('ps','in'))));
await t('listed spare says In on a whole-roster session',
  ()=>assertSucceeds(setDoc(doc(spare,'clubs/gvbl/sessions/srostersp/rsvps/ps'), RSVP('ps','in'))));
await t('listed spare withdraws from a whole-roster session',
  ()=>assertSucceeds(deleteDoc(doc(spare,'clubs/gvbl/sessions/srostersp/rsvps/ps'))));
await t('club spare NOT listed CANNOT answer a whole-roster session',
  ()=>assertFails(setDoc(doc(spare,'clubs/gvbl/sessions/sroster/rsvps/ps'), RSVP('ps','in'))));
await t('club spare NOT listed CANNOT answer a custom session',
  ()=>assertFails(setDoc(doc(spare,'clubs/gvbl/sessions/scustom/rsvps/ps'), RSVP('ps','in'))));
await t('regular (no isSpare) still answers a whole-roster session with spares',
  ()=>assertSucceeds(setDoc(doc(linked,'clubs/gvbl/sessions/srostersp/rsvps/pl'), RSVP('pl','in'))));
// Each waitlisted case starts from no doc: re-answering the same status must keep the
// stored respondedAt (see below), and these cases are about the flag, not the stamp.
const clearRsvp = (path) => env.withSecurityRulesDisabled((c) => deleteDoc(doc(c.firestore(), path)));
await clearRsvp('clubs/gvbl/sessions/scustomsp/rsvps/ps');
await t('self-RSVP may carry waitlisted: true',
  ()=>assertSucceeds(setDoc(doc(spare,'clubs/gvbl/sessions/scustomsp/rsvps/ps'), { ...RSVP('ps','in'), waitlisted:true })));
await clearRsvp('clubs/gvbl/sessions/scustomsp/rsvps/ps');
await t('self-RSVP may carry waitlisted: false',
  ()=>assertSucceeds(setDoc(doc(spare,'clubs/gvbl/sessions/scustomsp/rsvps/ps'), { ...RSVP('ps','in'), waitlisted:false })));
await t('self-RSVP CANNOT carry a non-bool waitlisted',
  ()=>assertFails(setDoc(doc(spare,'clubs/gvbl/sessions/scustomsp/rsvps/ps'), { ...RSVP('ps','in'), waitlisted:'yes' })));

console.log('\n--- self-RSVP respondedAt is the server clock (the waitlist order) ---');
// sessionLineup orders spares by respondedAt, so a self-answer may not choose its own: a
// new answer carries request.time (serverTimestamp()), and re-answering the same status
// keeps the stored stamp. Without this a spare could write last week's date and jump
// everyone already waiting.
const SP = 'clubs/gvbl/sessions/scustomsp/rsvps/ps';
const PAST = Timestamp.fromDate(new Date(Date.now() - 7 * 24 * 60 * 60 * 1000));
await clearRsvp(SP);
await t('self-RSVP CANNOT create with a forged past respondedAt',
  ()=>assertFails(setDoc(doc(spare,SP), { ...RSVP('ps','in'), respondedAt:PAST })));
await t('self-RSVP CANNOT create without respondedAt',
  ()=>assertFails(setDoc(doc(spare,SP), { playerId:'ps', status:'in', via:'app' })));
await t('self-RSVP creates with serverTimestamp',
  ()=>assertSucceeds(setDoc(doc(spare,SP), RSVP('ps','in'))));
await t('self-RSVP CANNOT change status with a forged past respondedAt',
  ()=>assertFails(setDoc(doc(spare,SP), { ...RSVP('ps','out'), respondedAt:PAST })));
await t('self-RSVP changes status with serverTimestamp',
  ()=>assertSucceeds(setDoc(doc(spare,SP), RSVP('ps','out'))));
await t('self-RSVP re-answers the same status keeping the stored respondedAt',
  async ()=>{ const s = await getDoc(doc(spare,SP));
    await assertSucceeds(setDoc(doc(spare,SP), { ...RSVP('ps','out'), respondedAt:s.data().respondedAt })); });
await t('self-RSVP CANNOT move respondedAt to the past without a status change',
  ()=>assertFails(setDoc(doc(spare,SP), { ...RSVP('ps','out'), respondedAt:PAST })));
// A stale page or a double tap writes a fresh stamp for the status already saved. The
// server clock can only move the player back, so it is allowed.
await t('self-RSVP may restamp respondedAt with serverTimestamp without a status change',
  ()=>assertSucceeds(setDoc(doc(spare,SP), RSVP('ps','out'))));
await t('self-RSVP CANNOT drop respondedAt without a status change',
  ()=>assertFails(setDoc(doc(spare,SP), { playerId:'ps', status:'out', via:'app' })));
// An RSVP from before the field existed has no stamp to keep.
await env.withSecurityRulesDisabled((c) => setDoc(doc(c.firestore(), SP), { playerId:'ps', status:'in', via:'app', uid:'sp' }));
await t('unstamped RSVP re-answered without respondedAt',
  ()=>assertSucceeds(setDoc(doc(spare,SP), { playerId:'ps', status:'in', via:'app', uid:'sp' })));
await t('unstamped RSVP CANNOT take a forged past respondedAt',
  ()=>assertFails(setDoc(doc(spare,SP), { ...RSVP('ps','in'), respondedAt:PAST })));
await t('unstamped RSVP re-answered with serverTimestamp',
  ()=>assertSucceeds(setDoc(doc(spare,SP), RSVP('ps','in'))));
await t('admin may still set any respondedAt',
  ()=>assertSucceeds(setDoc(doc(gAdmin,SP), { ...RSVP('ps','in','admin'), respondedAt:PAST })));
await t('admin writes spareIds + playersNeeded on a series',
  ()=>assertSucceeds(updateDoc(doc(gAdmin,'clubs/gvbl/series/sr1'), { spareIds:['ps'], playersNeeded:12 })));
await t('admin writes spareIds + playersNeeded on a session',
  ()=>assertSucceeds(updateDoc(doc(gAdmin,'clubs/gvbl/sessions/s1'), { spareIds:['ps'], playersNeeded:10 })));
await t('scorer CANNOT write spareIds on a session',
  ()=>assertFails(updateDoc(doc(gScore,'clubs/gvbl/sessions/s1'), { spareIds:['pu'] })));
await t('scorer CANNOT write playersNeeded on a session',
  ()=>assertFails(updateDoc(doc(gScore,'clubs/gvbl/sessions/s1'), { playersNeeded:4 })));
// waitlistNotifiedIds is the promotion email's once-only record, written by the cron
// with the Admin SDK. No client but an admin may touch it.
await t('scorer CANNOT write waitlistNotifiedIds',
  ()=>assertFails(updateDoc(doc(gScore,'clubs/gvbl/sessions/s1'), { waitlistNotifiedIds:['ps'] })));
await t('linked player CANNOT write waitlistNotifiedIds',
  ()=>assertFails(updateDoc(doc(spare,'clubs/gvbl/sessions/scustomsp'), { waitlistNotifiedIds:['ps'] })));
// isSpare is admin-written like the rest of players/. A club spare clearing their own
// flag would put themselves into every whole-roster session.
await t('linked club spare CANNOT clear their own isSpare',
  ()=>assertFails(updateDoc(doc(spare,'clubs/gvbl/players/ps'), { isSpare:false })));
await t('linked player CANNOT set their own isSpare',
  ()=>assertFails(updateDoc(doc(linked,'clubs/gvbl/players/pl'), { isSpare:true })));
await t('linked club spare CANNOT clear isSpare while leaving',
  ()=>assertFails(updateDoc(doc(spare,'clubs/gvbl/players/ps'), { uid:deleteField(), leftAt:serverTimestamp(), isSpare:false })));
await t('admin toggles isSpare',
  ()=>assertSucceeds(updateDoc(doc(gAdmin,'clubs/gvbl/players/pu'), { isSpare:true })));

// Account linking is server-side only. If a client could write `uid` onto a player, the
// self-RSVP rule above would let anyone claim any roster spot.
await t('user CANNOT link themselves to an unlinked player',
  ()=>assertFails(updateDoc(doc(outsid,'clubs/gvbl/players/pu'), { uid:'out' })));
await t('user CANNOT relink a linked player to themselves',
  ()=>assertFails(updateDoc(doc(outsid,'clubs/gvbl/players/pl'), { uid:'out' })));
await t('linked user CANNOT edit their own player doc',
  ()=>assertFails(updateDoc(doc(linked,'clubs/gvbl/players/pl'), { name:'Lin 2' })));

await t('public CANNOT get an rsvp token',       ()=>assertFails(getDoc(doc(anon,'clubs/gvbl/rsvpTokens/rtok'))));
await t('public CANNOT list rsvp tokens',        ()=>assertFails(getDocs(collection(anon,'clubs/gvbl/rsvpTokens'))));
await t('outsider CANNOT get an rsvp token',     ()=>assertFails(getDoc(doc(outsid,'clubs/gvbl/rsvpTokens/rtok'))));
await t('outsider CANNOT list rsvp tokens',      ()=>assertFails(getDocs(collection(outsid,'clubs/gvbl/rsvpTokens'))));
await t('linked player CANNOT get an rsvp token',()=>assertFails(getDoc(doc(linked,'clubs/gvbl/rsvpTokens/rtok'))));
await t('scorer CANNOT get an rsvp token',       ()=>assertFails(getDoc(doc(gScore,'clubs/gvbl/rsvpTokens/rtok'))));
await t('scorer CANNOT list rsvp tokens',        ()=>assertFails(getDocs(collection(gScore,'clubs/gvbl/rsvpTokens'))));
await t('scorer CANNOT create an rsvp token',    ()=>assertFails(setDoc(doc(gScore,'clubs/gvbl/rsvpTokens/stok'), { playerId:'pu' })));
await t('admin gets an rsvp token',              ()=>assertSucceeds(getDoc(doc(gAdmin,'clubs/gvbl/rsvpTokens/rtok'))));
await t('admin lists rsvp tokens',               ()=>assertSucceeds(getDocs(collection(gAdmin,'clubs/gvbl/rsvpTokens'))));
await t('admin creates an rsvp token',           ()=>assertSucceeds(setDoc(doc(gAdmin,'clubs/gvbl/rsvpTokens/ntok'), { playerId:'pl', createdAt:serverTimestamp() })));
await t('admin CANNOT update an rsvp token',     ()=>assertFails(updateDoc(doc(gAdmin,'clubs/gvbl/rsvpTokens/ntok'), { playerId:'pu' })));
await t('admin deletes an rsvp token',           ()=>assertSucceeds(deleteDoc(doc(gAdmin,'clubs/gvbl/rsvpTokens/ntok'))));
await t('gvbl admin CANNOT read other club rsvp tokens',
  ()=>assertFails(getDoc(doc(gAdmin,'clubs/other/rsvpTokens/otok'))));
await t('super admin reads any rsvp token',      ()=>assertSucceeds(getDoc(doc(superA,'clubs/other/rsvpTokens/otok'))));

console.log('\n--- roster: add from a public profile, and leaving a roster ---');
// `pleave` is linked to `lk` (the account `linked` above). `pother` is linked to someone
// else. Each denial below changes something that is really different from what is stored
// — an identical write affects no keys and would pass hasOnly() vacuously.
await env.withSecurityRulesDisabled(async (c) => {
  const d = c.firestore();
  await setDoc(doc(d,'clubs/gvbl/players/pleave'), { name:'Leo', nameLower:'leo', position:'Setter', uid:'lk', profileLinked:true, isManager:false });
  await setDoc(doc(d,'clubs/gvbl/players/pother'), { name:'Ola', nameLower:'ola', uid:'someone', profileLinked:true, isManager:false });
  await setDoc(doc(d,'profiles/pubu'), { displayName:'Sam Public', displayNameLower:'sam public', isPublic:true, lookingForPickup:false, state:'MA', skillLevel:'', positions:['Libero'] });
  await setDoc(doc(d,'profiles/privu'), { displayName:'Sam Private', displayNameLower:'sam private', isPublic:false, lookingForPickup:false, state:'MA', skillLevel:'' });
});
const FROM_PROFILE = { name:'Sam Public', nameLower:'sam public', position:'Libero', uid:'pubu', photoURL:null, profileLinked:true, isManager:false };
const LEAVE = { uid:deleteField(), profileLinked:deleteField(), leftAt:serverTimestamp() };

await t('admin searches public profiles by name prefix',
  ()=>assertSucceeds(getDocs(query(collection(gAdmin,'profiles'), where('isPublic','==',true), orderBy('displayNameLower'), startAt('sam'), endAt('sam'), limit(8)))));
await t('profile search without isPublic is refused (would reach private drafts)',
  ()=>assertFails(getDocs(query(collection(gAdmin,'profiles'), orderBy('displayNameLower'), startAt('sam'), endAt('sam')))));
await t('admin adds a player linked to a profile account',
  ()=>assertSucceeds(setDoc(doc(gAdmin,'clubs/gvbl/players/pfrom'), FROM_PROFILE)));
await t('scorer CANNOT add a player from a profile',
  ()=>assertFails(setDoc(doc(gScore,'clubs/gvbl/players/pfrom2'), FROM_PROFILE)));
await t('other club admin CANNOT add a player here',
  ()=>assertFails(setDoc(doc(ctx('zz','z@example.com'),'clubs/gvbl/players/pfrom3'), FROM_PROFILE)));

await t('another user CANNOT unlink a player linked to someone else',
  ()=>assertFails(updateDoc(doc(outsid,'clubs/gvbl/players/pleave'), LEAVE)));
await t('signed out CANNOT unlink a player',
  ()=>assertFails(updateDoc(doc(anon,'clubs/gvbl/players/pleave'), LEAVE)));
await t('linked user CANNOT rename while leaving',
  ()=>assertFails(updateDoc(doc(linked,'clubs/gvbl/players/pleave'), { ...LEAVE, name:'Leo 2' })));
await t('linked user CANNOT make themselves manager while leaving',
  ()=>assertFails(updateDoc(doc(linked,'clubs/gvbl/players/pleave'), { ...LEAVE, isManager:true })));
await t('linked user CANNOT make themselves manager',
  ()=>assertFails(updateDoc(doc(linked,'clubs/gvbl/players/pleave'), { isManager:true })));
await t('linked user CANNOT hand the entry to another uid',
  ()=>assertFails(updateDoc(doc(linked,'clubs/gvbl/players/pleave'), { uid:'out' })));
await t('linked user CANNOT stamp leftAt and stay linked',
  ()=>assertFails(updateDoc(doc(linked,'clubs/gvbl/players/pleave'), { leftAt:serverTimestamp() })));
await t('linked user CANNOT backdate leftAt',
  ()=>assertFails(updateDoc(doc(linked,'clubs/gvbl/players/pleave'), { uid:deleteField(), leftAt:new Date('2020-01-01T00:00:00Z') })));
await t('linked user CANNOT delete the entry',
  ()=>assertFails(deleteDoc(doc(linked,'clubs/gvbl/players/pleave'))));
await t('linked user CANNOT unlink a different linked entry',
  ()=>assertFails(updateDoc(doc(linked,'clubs/gvbl/players/pother'), LEAVE)));
await t('linked user leaves the roster (unlinks themselves)',
  ()=>assertSucceeds(updateDoc(doc(linked,'clubs/gvbl/players/pleave'), LEAVE)));
await t('...and the entry is kept, unlinked',
  async ()=>{ const s = await getDoc(doc(anon,'clubs/gvbl/players/pleave'));
    if (!s.exists() || 'uid' in s.data() || 'profileLinked' in s.data() || s.data().name !== 'Leo') throw new Error('entry not kept as expected'); });
await t('...and they CANNOT link themselves back',
  ()=>assertFails(updateDoc(doc(linked,'clubs/gvbl/players/pleave'), { uid:'lk' })));
await t('unlinked user CANNOT set uid with a leave-shaped write',
  ()=>assertFails(updateDoc(doc(outsid,'clubs/gvbl/players/pu'), { uid:'out', leftAt:serverTimestamp() })));
await t('unlinked user CANNOT stamp leftAt on an unlinked entry',
  ()=>assertFails(updateDoc(doc(outsid,'clubs/gvbl/players/pu'), { leftAt:serverTimestamp() })));
await t('admin can still relink a left entry',
  ()=>assertSucceeds(updateDoc(doc(gAdmin,'clubs/gvbl/players/pleave'), { uid:'lk' })));

await env.cleanup();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail?1:0);
