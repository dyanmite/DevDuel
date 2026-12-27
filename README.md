# Baton

**WhatsApp knows who asked for the camera. Baton knows who is responsible for it right now.**

Baton is a phone-first web app for the gear that college clubs and labs share: cameras, mics, projectors, dev boards. When gear changes hands, the next person scans a code, checks the item and accepts it. **Until they accept, it is still on you.**

- Live app: https://dev-duel-livid.vercel.app
- Demo video (4:37): https://youtu.be/mYdLXUrn22Y
- Workflow, design and limits: [docs/PROJECT.md](docs/PROJECT.md)

## Try it in one minute

1. Open the live app and tap **Try it with sample people**. You get a private practice club; no sign-up.
2. As **Asha**, open the Canon kit and tap **Hand it to someone**.
3. Scan the code with a second phone, or tap **Switch to the other person and scan it** and choose **Bala**.
4. Leave the lens cap unticked and accept. Bala is now responsible, and the missing cap stays on Asha's record.
5. On the **Switch person** page, open **See what happens when everyone taps at once** to fire real simultaneous requests.

## Run it locally

Needs Node 22.18 or newer. No Docker: the database is a real Postgres 17 that npm downloads.

```
npm install
cp .env.example .env.local
npm run db          # leave running in its own terminal
npm run dev         # http://localhost:3000
npm test            # starts its own databases
```

## Deploy

1. Create a Postgres database (we use Neon) and import this repository into Vercel.
2. Set `DATABASE_URL`. The build creates the tables the first time and applies later changes.
3. Optional: `CRON_SECRET`, the VAPID keys for phone alerts, and the Google values for college sign-in. See [.env.example](.env.example).

4. Optional: for hourly reminders, add `CRON_SECRET` as a GitHub Actions secret too, and put your address in `.github/workflows/reminders.yml`. Without it, reminders run daily.

Without the Google values, only practice clubs work.

## Where things are

| Path | What it holds |
|---|---|
| `db/schema.sql` | Tables, and the rules the database enforces by itself |
| `db/changes.sql` | Columns added since, safe to run on every deploy |
| `lib/custody.ts` | Handover, unsigned claims, disputes, overrides |
| `lib/bookings.ts` | Bookings and their limits |
| `lib/sweep.ts` | Reminders, no-shows, escalation |
| `lib/queries.ts` | Everything the pages read |
| `app/actions.ts` | Forms to rules; no logic of its own |
| `tests/` | Races, expiry, disputes, limits, privacy |

## Stack and credits

Next.js, React, TypeScript, PostgreSQL, `pg`, `qrcode`, `web-push`, and `embedded-postgres` for development. Fonts: Schibsted Grotesk and Permanent Marker, from Google Fonts. No template was used.

## AI tools used

Claude Code (Anthropic) was used for exploring the idea, writing code, tests and documentation, and reviewing edge cases. The team directed the work and reviewed the result.
