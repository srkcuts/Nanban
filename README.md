# Nanban, Phase 1

Invite-only 1-to-1 text chat PWA (black and gold). Supabase backend, plain HTML/JS, no build step.

## Setup (one time, about 10 minutes)

1. Go to supabase.com, create a free project.
2. **SQL Editor > New query**, paste all of `sql/schema.sql`, Run.
3. **Authentication > Sign In / Providers > Email**: turn **OFF "Allow new users to sign up"**. This makes the app invite-only.
4. **Authentication > Users > Add user > Create new user**: for each friend, enter email and password, tick "Auto Confirm User". In "User Metadata" put
   `{"username":"ravi","display_name":"Ravi"}`
   (username: 3-20 chars, lowercase letters, digits, underscore).
5. **Project Settings > API**: copy Project URL and anon public key into `config.js`.
6. Push this folder to a GitHub repo and turn on GitHub Pages (or any static host). It must be https.
7. Open the link on the phone, then Add to Home Screen.

Give each friend their email and password. To start a chat, tap + and type their username.

## Notes

- The anon key in `config.js` is public by design. The database rules (row level security) are what protect messages: only the two people in a chat can read or write it. These rules were tested locally (12 checks).
- Free Supabase projects pause after 1 week with no activity. Opening the app weekly avoids it.
- Update `CACHE` in `sw.js` (nanban-v1 to v2) when you change app files, so phones pick up the new version.
- Phase 2 (photos and stickers): see below.

## Phase 2 update: photos and stickers

1. Supabase > SQL Editor > New query > paste all of `sql/phase2.sql` > Run. (Needs `schema.sql` run first.)
2. Replace these files in the GitHub repo with the ones from the zip: `index.html`, `style.css`, `app.js`, `sw.js`. Add `sql/phase2.sql` too. Do not touch `config.js`.
3. Wait 1-2 minutes, open the site, Ctrl+Shift+R (phone: close and reopen the app).

What you get: photo button (auto-shrunk to about 1280 px before upload, so the free 1 GB lasts long), sticker button with 16 built-in stickers and "Mine" for your own picture stickers. Photos are in a private bucket, only the two people in that chat can open them.

## Phase 3 update: voice notes

1. Supabase SQL Editor: run `sql/phase2.sql` first (if not done yet), then `sql/phase3.sql`. Run each file only once.
2. Replace `index.html`, `style.css`, `app.js`, `sw.js` in the GitHub repo and add the `sql` files. Do not touch `config.js`.
3. Open the site, Ctrl+Shift+R. On the phone the browser will ask for microphone permission the first time.

How it works: when the message box is empty the gold button is a mic. Tap it to record (up to 3 minutes), tap the arrow to send, or x to cancel. Voice notes are about 0.25 MB per minute, stored in the same private bucket as photos.

## Phase 4: push notifications

1. Supabase SQL Editor: run `sql/phase4.sql` once.
2. Edge Functions: create function `push`, paste `edge-function/push.ts`, deploy, turn **Verify JWT OFF**.
3. Edge Functions > Secrets: `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`, `WEBHOOK_SECRET`.
4. SQL: insert `push_url` and `push_secret` into `private_settings`.
5. Upload changed files to GitHub, hard refresh, tap "Enable notifications".

Never commit the VAPID private key or webhook secret.

## Set 1: ticks, typing, online, unread count, older messages

1. Supabase SQL Editor: run `sql/set1.sql` once (before uploading the app files).
2. Upload `app.js`, `index.html`, `style.css`, `sw.js`, `README.md` and `sql/set1.sql`.
3. Close and reopen the app on every phone.

Users who have chats can no longer be deleted in the dashboard, so history is never lost. The push function is deployed as `clever-worker`.

## Set 2: reply, forward, edit, delete, reactions, stars

1. Supabase SQL Editor: run `sql/set2.sql` once (after set1.sql, before uploading the app files).
2. Upload `app.js`, `index.html`, `style.css`, `sw.js`, `README.md` and `sql/set2.sql`.
3. Close and reopen the app on every phone.

Hold a message (computer: right click) for actions, swipe right to reply. Edit works for 15 minutes.
Originals of edited and deleted messages stay in the `message_archive` table (Supabase dashboard only).

## Set 3: video, documents, captions, profiles, search, wallpaper, backup

1. Supabase SQL Editor: run `sql/set3.sql` once (after set2.sql, before uploading the app files).
2. Upload `app.js`, `index.html`, `style.css`, `sw.js`, `README.md` and `sql/set3.sql`.
3. Close and reopen the app on every phone.

Files are limited to 16 MB. Tap the name at the top of a chat for profile, search, wallpaper and backup.
Tap your @name below the chat list for your photo, name, about and a backup of all chats.
A backup is a text copy of the messages; photos, videos and documents stay only in Supabase.

## Redesign: light and dark

Upload `app.js`, `index.html`, `style.css`, `sw.js`, `README.md`. No SQL change. Theme: the menu at the top of the chat list.

## Emoji keyboard and animated stickers

Upload `app.js`, `index.html`, `style.css`, `sw.js`, `README.md`. No SQL change. Both phones need the update to see the new stickers.

## Download

Upload `app.js`, `index.html`, `style.css`, `sw.js`, `README.md`. No SQL change.

## Fixed header and message box

Upload `app.js`, `index.html`, `style.css`, `sw.js`, `README.md`. No SQL change.

## Set 4: calls, pin / mute / archive, shared media, app lock, several photos

1. Supabase > SQL Editor: run `sql/set4.sql` once (before uploading the app).
2. Upload `app.js`, `index.html`, `style.css`, `sw.js`, `README.md`, `sql/set4.sql`.

### Calls on mobile data (TURN, optional)
Calls go directly between the two phones. Some mobile networks block that; the call then fails with
"Could not connect". A relay (TURN) server fixes it, for example the free Open Relay plan at metered.ca.
Save its ICE server list (never commit it to GitHub) with this in the SQL Editor:

```sql
insert into private_settings (key, value) values ('ice_servers', '[{"urls":"turn:HOST:443","username":"USER","credential":"PASSWORD"}]')
on conflict (key) do update set value = excluded.value;
```

## Set 5: storage meter and folder backup

1. Supabase > SQL Editor: run `sql/set5.sql` once (before uploading the app).
2. Upload `app.js`, `index.html`, `style.css`, `sw.js`, `README.md`, `sql/set5.sql`.

Full backup: on a computer, open the site in Chrome or Edge, log in, Settings > Storage and backup >
Back up everything to a folder. Choose the same folder each time. Do not put that folder inside the repo.

## Call speaker button

Voice calls start on the earpiece (Android Chrome); tap Speaker for the loudspeaker. iPhone chooses by itself.

## Calls that drop

The app now reconnects for up to 45 seconds and keeps the screen on. Between Wi-Fi and mobile data a TURN
server is usually needed. With a free account at metered.ca, run this once in the SQL Editor with your own
username and password (never commit them):

```sql
insert into private_settings (key, value) values ('ice_servers', jsonb_build_array(jsonb_build_object(
  'urls', jsonb_build_array('turn:global.relay.metered.ca:80', 'turn:global.relay.metered.ca:443',
                            'turns:global.relay.metered.ca:443?transport=tcp'),
  'username', 'USERNAME', 'credential', 'PASSWORD'))::text)
on conflict (key) do update set value = excluded.value;
```

## Set 6: link preview, camera, share to Nanban, voice speed, drafts, photo edit, location, pin

1. Supabase > SQL Editor: run `sql/set6.sql` once.
2. Supabase > Edge Functions: new function named `link-preview`, paste `edge-function/link-preview.ts`,
   deploy, and turn "Verify JWT" OFF.
3. Upload the app files.
4. "Share to Nanban" (Android): remove the installed app and install it again, so the phone learns about it.
