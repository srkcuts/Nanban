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
