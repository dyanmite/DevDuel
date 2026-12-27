# Baton: project documentation

Focus area 5, booking shared resources, taken one step further: not only who *booked* the gear, but who *has* it.

## 1. The workflow and who uses it

College clubs and labs share expensive gear. Three kinds of people are involved:

- **Gear managers**, usually a student secretary or lab assistant, who hand things out and answer for them.
- **Borrowers**, who need a camera for one shoot and often pass it straight to the next person.
- **The next person**, who planned around gear that may not come back.

Today it runs on a WhatsApp group ("who has the tripod?") and a sheet.

*This describes the workflow as we have seen and reasoned about it. We have not run a formal survey, so we make no claims about how often each failure happens.*

## 2. Why the current way fails

| Today | What goes wrong |
|---|---|
| The sheet records who *took* the item | Asha gives it to Bala, Bala gives it to Chitra. The sheet still says Asha |
| Nobody checks the item when it changes hands | Damage is found weeks later, with no way to say when it happened |
| "Can I have it Friday?" in a chat | Two people get a yes |
| Reminders depend on one person asking | Late gear is found when the next shoot needs it |

A sheet cannot fix this, because the person giving the item away has no reason to update it.

## 3. The idea

**You stay responsible until someone else accepts.**

That one rule gives the right person a reason to act. The giver *wants* the scan, because it clears their name. The receiver wants to check properly, because from then on it is on them.

**Why people would switch.** One club with one camera is enough. The manager hands gear out only through Baton, and borrowers just open a link. WhatsApp stays, for talking.

**What is new, and what is not.** Asset trackers with QR codes and custody records exist, such as Shelf, Cheqroom and EZOfficeInventory. In the public pages we read, custody is mostly assigned by staff. Baton's focus is student-to-student handover: the receiver must accept the condition, the giver stays liable until then, and there is a fair way out when someone refuses to answer.

## 4. How a handover works

```
offered --scan--> claimed --accept--> accepted   (responsibility moves here, and only here)
   |                 |---refuse----> refused     (giver still responsible)
   |                 '---10 min----> expired
   '---------cancel / new code / 60 s
```

If it changed hands without a scan:

```
open --yes--> confirmed                          (moves, marked "confirmed later")
  |---no----> denied --manager decides--> upheld or rejected
  '--silent for 24 h----^
```

Silence never moves responsibility. Otherwise anyone could blame a person who was offline.

## 5. Architecture

```
Phone browser --> Next.js on Vercel --> PostgreSQL
                     |  server actions: read the form, call one rule
                     |  rules (lib/): one transaction each
                     '- after commit: push alerts
Hourly job --------> the same time-based rules
```

**Data model.** `clubs`, `members`, `items`, `custody`, `handovers`, `claims`, `bookings`, `issues`, `events`, `notices`, `photos`.

The main choice is keeping **bookings** and **custody** apart. A booking is a right to collect in the future; custody is a fact about now. They often disagree, and the app shows that instead of hiding it.

**The rules the database enforces itself**

| Rule | How |
|---|---|
| Never two responsible holders at one instant | Exclusion constraint on item and time range in `custody` |
| Never overlapping bookings | Exclusion constraint on active `bookings` |
| One open handover per item | Partial unique index |
| Each turn is handed on once | Partial unique index on accepted handovers |
| History cannot be edited | Trigger on `events` |

**Concurrency.** Everything about an item first locks that item's row, then reads the facts again. The constraints are a second line of defence.

**Failures.** Accepting twice gives the same answer once. The giver's screen turns green only when the server says so. Alerts are sent after commit, so a failed alert can never undo a handover.

## 6. The messy parts

| Situation | What happens |
|---|---|
| Several people scan at once | One gets it; the others are told who |
| Screenshot of the code is forwarded | Codes last 60 seconds, and the giver sees who scanned and can cancel |
| Receiver walks off without accepting | The giver reports it. Reminders pause, and a manager decides after 24 hours |
| Receiver refuses | A reason is required; the giver keeps it |
| Handed over without scanning | Either side reports it and the other confirms. Claimed and recorded times are both kept |
| Nobody reports it | A manager starts a gear check. Every holder is asked if they still have it, and the manager sees who has not answered |
| Someone finds or is given an item | Scanning its sticker asks "Is this in your hands?" and the recorded holder is asked to confirm |
| Missing part | Stays on the turn it went missing in, not on the next person |
| Damage found later | Within an hour it counts against the previous turn, labelled as reported after accepting. The other side can reply |
| "It was like that when I got it" | The receiver sees the photo from when the giver received it, and can take a new one. A photo from an earlier turn is never shown, because it could blame the wrong person |
| Same slot booked twice | Refused, naming who has it |
| Booker does not come | Released after 30 minutes, but only if the item really was in the store |
| Late return | Reminder, then the manager; the next booker is warned |
| Hoarding | 3 bookings at a time, 3 days each, none while overdue |
| Fake accounts | Google sign-in and a private invite link. A college can also limit sign-in to its own email addresses |
| Manager override | Always possible, needs a reason, shown as "not signed", and everyone affected is told |
| Manager in a dispute | Another manager must decide |
| Last manager leaves | Not allowed. Nor can anyone leave while holding gear |
| People who never open the app | Phone alerts, plus a button that asks on WhatsApp |
| Privacy | Members see who has an item. Photos and history are for managers and people involved |

## 7. Honest limits

- **People can skip the scan.** We cannot stop that. The record then shows the last person who accepted, and that person has a reason to fix it. Gear checks and sticker scans help find it sooner, but an answer to a check is still someone's word.
- **It narrows down damage; it does not prove it.** Before-and-after photos help, but they are optional and can miss things. So there are no automatic fines.
- **A club with one manager** cannot settle that manager's own disputes until it adds a second. The manage page says so until there are two.
- **Someone with direct database access** could still change records. Next step: link each record to the one before it with a hash, and keep the latest hash outside the database, so a change would show.
- **Reminders can be late.** An hourly GitHub Actions job sends them in the daytime, and GitHub may delay or skip a run. A daily Vercel job is the backup, and they are also worked out whenever anyone opens the club page.
- **Alerts are best effort.** On iPhones they need Baton added to the home screen, and the inbox shows how.
- **No offline mode.** With no network, nothing changes hands in the record. Two phones that cannot reach the server could each name a different holder, so we do not guess. Once online, either side can report it and the other confirms.

**What breaks first at 10 times the users?** We expect photo storage first, because photos sit in the database; they would move to object storage. Next, the reminder check on every club page, which would move to a queue. Handovers lock one item each, so clubs do not slow each other down. This is reasoning, not a load test.

## 8. Beyond the campus

The same rule fits anywhere shared equipment moves between people, such as test devices in a product company, or tools on a site. We built for one campus workflow first.
