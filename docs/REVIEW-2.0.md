# Naplet 2.0: review of security, stability and performance

Reviewed in December 2026: the iPhone app (version 2.0), its iCloud sync, the widget, the web screens and the Home Assistant add-on. The fixes are on the branch `review-2.0`, starting from commit `84d7bbe` (add-on 1.15.1, app build 8). Nothing was merged to `main`, installed on a phone, uploaded to TestFlight, or changed in CloudKit Console or App Store Connect. (Section 8 describes what happened after the review: more work on a second branch, and the merge of both into `main`.)

## 1. Verdict

**The version you are running (build 8) was not safe to rely on as the only copy of your child's log.** It worked day to day, but I found several ordinary situations in which it silently lost or overwrote what someone had logged, and three in which it could remove a whole child's log from every phone. None of them needed an attacker. They needed an old iPad being switched on, two people tapping at the same time, or the widget reading the database at the wrong moment.

**The branch `review-2.0` fixes every one of those that I found**, along with the security holes in sharing and the slowdowns that would have come with years of data. The parts that decide what happens to your data (the on-phone database, the merge rules, the server and the screens) are covered by 217 automated checks that pass, where there were 122 before.

**The whole app has also been built on your Mac** (Xcode 27.3, no errors), the phone tests pass there against Apple's real frameworks, and the app ran in a Simulator with a log of 30,000 entries. What that run could not cover is real iCloud: the Simulator had no iCloud account.

What worries me most, in order:

1. **I could not test against real iCloud.** The sync rules are tested with made-up iCloud records, and I read every line of the code that talks to Apple's sync engine, but nobody has yet watched two real phones sync this version. Before your family updates, do the two-phone check in section 3.
2. **iCloud is a sync, not a backup.** When someone deletes an entry, it is gone from every phone within seconds, and nothing keeps an older copy. The fixes make accidents much less likely, but the app still has no second copy of the log to go back to. An automatic backup is the first thing I would add.
3. **Some limits of sharing are softer than they look.** They are not fixed, and their details are kept out of this file, which may be public. See the private report that goes with this file.
4. **VoiceOver users cannot use the app properly** (the time picker cannot be operated at all). That matters for the App Store, and for anyone in the family who relies on it.

If you do the two-phone check and it passes, I would trust this branch with your family's log. I would not have said that about build 8.

**Since this review, worries 2 and 4 have been worked on.** A second branch adds undo and "Recently deleted" for entries, a daily backup on the phone, VoiceOver support, and a tidier flow on Home and in the forms. It also adds one permanent iCloud field. Section 8 describes that work and what is and is not checked; the rest of this report describes the branch `review-2.0` as it was reviewed.

## 2. What I fixed, most serious first

Each item says what was wrong, what happens now, and in brackets how it was checked. The letters are explained in section 5: **S** phone logic tests, **U** upgrade test, **P** server tests, **B** browser tests, **Q** query comparison, **M** seen working in the app on your Mac's Simulator, **R** checked by reading the code only.

### Could lose a whole log

1. **A phone that had been off for a month could delete a restored child everywhere.** A deleted child is removed for good after 30 days. Every phone decided that for itself, whenever a screen or the widget asked for data, before it had heard from iCloud. An old phone that still believed "deleted 31 days ago" would remove the child, and that removal then travelled to every other phone, even if the child had been restored weeks earlier. Now only a phone that has just completed a fetch from iCloud removes anything, the widget never does, and the check is repeated inside the same database transaction as the removal. [S for the database part; R for "only after a successful fetch"]
2. **Resetting encrypted iCloud data emptied the log on the phones.** When a person resets their end-to-end encrypted iCloud data (Apple offers this after a forgotten password), iCloud reports each zone as removed. The app treated that like "the owner deleted this child" and deleted its own copy. Now the phone keeps its copy and uploads it again. [S for the re-upload; R for recognising the event]
3. **Changes from iCloud could be dropped for good.** If the database was busy when a batch of changes arrived (the widget is a separate process reading the same file), the batch failed, and Apple's engine does not send a batch twice. The database had no waiting time set at all, so "busy" was common. Now the database waits up to five seconds for the other process, a failed batch is retried, and if it still fails the phone fetches everything again at the next start. One record that cannot be stored no longer takes the rest of its batch with it. [S; R for the retry and the fetch-again flag]
4. **The app stopped at launch if it could not open the database.** For example right after a restart, before the phone was first unlocked. It now opens the database when it first needs it and reports an error instead of stopping. [S for the store; R for the app start]

### Silently overwrote what someone logged

5. **A screen that was behind wiped other people's changes.** The screens saved a whole entry from their own copy. If your wife logged a night wake and your phone, still showing the sleep without it, tapped Stop, her wake was erased. The same happened with Awake, Back asleep and any edit form left open. Now every save says which version of the entry it was made from. One-tap actions are applied to the latest version. An edit form that is behind is refused with "Someone else just changed this", and you make the change again on the current version. This is fixed on the server and on the phone. [P, S, B, M]
6. **Between phones, the later phone's whole entry replaced the other's.** With iCloud, if one phone added a note while another ended the sleep, one of the two changes was lost, depending on timing. Now changes are merged field by field against the version iCloud last held. Details inside an entry are merged one by one, and a sleep's night wakes are merged wake by wake. The later change wins only when both phones changed the very same field. [S, U]
7. **An old copy could be uploaded as if it were the newest.** In two situations (signing in to iCloud again, and a record that was queued although it had not changed) a phone stamped its copy with the current time and uploaded it, which could roll back a newer edit made elsewhere. Now a record is uploaded only when it really has a change waiting, and it carries the time it was really changed. [S]
8. **A change made at the exact moment iCloud changes arrived could be lost.** Incoming changes and the list of changes waiting for upload were read and written in separate steps. They are now handled in one transaction that holds the write lock from its start. [S, R]
9. **Deletes that iCloud refused were forgotten**, so a deleted entry could come back later. They are now retried or settled according to the reason. [R]
10. **Edits rounded values you did not touch.** Opening an entry and saving it dropped the seconds from its times, and turned a 3,456 g weight shown as "3.5 kg" into 3,500 g. Now a field that was not retyped keeps its exact stored value, and details that a form does not show are kept. [B]
11. **Undo could put an entry back under the wrong child** if you switched child between Delete and Undo. [B]
12. **On the server, removing a child for good could overtake a Restore** that arrived a moment earlier. The check and the removal now happen in one step. [P]

### Sharing and security

13. **A person you shared one child with could write to your other children.** Records arriving through a share were not checked against the zone they came in. Someone with access to one child's log, using their own tools rather than the app, could have changed another child's entries, or your units and food list. Now a record is accepted only if it belongs to the zone it arrived in. [S]
14. **"Add only" could be sidestepped.** The check read the entry's id differently from the code that then acted on it, and it allowed the change when it could not tell who was asking. It now reads the id the same way and refuses when in doubt. [S]
15. **Text from other phones could become part of the page.** An entry's kind, the unit names and several plan settings were written into the page without being made safe. The app's rule against running scripts written into a page meant this could not run code, but it could deface or blank a screen. All of these are now shown as plain text, and numbers are brought into a sensible range. [B]
16. **One damaged or made-up record could blank Home or History, stop the app, or stop the widget.** For example a time far outside any real date made a sum overflow, which stops a Swift program at once. Records are now checked when they arrive (kinds, times between 2000 and 2100, sizes, valid details), sums cannot overflow, and a screen skips an entry it cannot show. Entries of a kind that a newer version might add are kept. [S, B; R for the widget and reminders]
17. **In a log you may only view, your changes stayed on your phone only.** The app let you make them, iCloud refused them, and from then on your phone showed things nobody else saw. Now, once iCloud confirms the log is view only, those changes are undone and a message tells you how many. [S for the undoing; R for the message]
18. **The widget could change the database.** It opened it with full rights and could even create an empty one. It now opens it read-only. [S for the read-only mode; R for the widget itself]
19. **A second person sharing the same child with you replaced the first.** The second invitation is now refused with an explanation. [S]
20. **After switching to a different iCloud account, the previous person's log was uploaded into it.** Now nothing is uploaded to another account by itself. See item 10 in section 3 for what is still open here. [S, R]
21. **An entry could be moved to another child by a change request** on the phone, which also let it slip between logs with different sharing rules. Refused now; the screens never did this. [S]
22. **Smaller ones.** A plan-settings request could remove the family's shared pet reminder. Time and date checks accepted a trailing line break. Restoring a child that was not deleted still caused an upload. A unit sent as something other than text made the server answer with an error page. [S, P]

### Reliability

23. **Tapping Save or Start twice logged two entries.** The same applied to adding a child, a food or an appointment. A second tap now does nothing while the first is being saved. [B]
24. **Most failures were silent.** In Home Assistant and in the paired app, a tap that could not be saved showed nothing. Every failure now shows a message, and a first load that fails offers "Try again". [B]
25. **History stopped at the newest 2,000 entries** of the period on screen, which is about two months of busy logging. Older days simply looked empty. It now loads in pieces with no ceiling. [B, M]
26. **Exports from the phone** wrote about half of all times one millisecond early (so an export imported again could add duplicates), and a note containing a Windows line break split its row. [S]
27. **The sync code read and wrote its own state from several threads without a lock**, and created each iCloud zone again with every upload. [R]
28. **Summary could open on the day the app was last started** instead of today. [R]
29. **With nobody signed in to iCloud, Settings counted "changes waiting to upload"** without saying why nothing was being uploaded. It now says "Sign in to iCloud in the Settings app to back up and sync" for as long as that is the case. [M]

### Speed with years of data

30. **Every open screen read the child's whole log every 20 seconds**, on the phone and on the server, and so did the Home Assistant sensors. With two indexes and a query written as three lookups, "today" on a test log of 78,000 entries (several years) went from 11.7 ms to 0.09 ms, a 31-day window from 14.1 ms to 3.3 ms. The new query returned exactly the same rows as the old one in 3,000 random comparisons. In the app itself, with 30,000 entries, Home's data took 1 ms and a week of History 4 ms. [Q, P, S, M]
31. **Import read the whole log** to find duplicates; it now reads only the days the file covers. **Export** on the phone built a date formatter for every cell and ran on the main thread, freezing the app on a long log; it now runs in the background. **"Show older" in History** fetched everything again; it now fetches only the added week and keeps your place. The list of changes waiting for upload is no longer read on the main thread. [P, S, B, M; R for the threads]

## 3. What still needs doing, most important first

1. **Check sync on two real iPhones before the family updates.** Install a development build from Xcode on two phones signed in to different iCloud accounts, with one child shared. Then: log on both while one is in aeroplane mode and bring it back; add a note on one and stop the same sleep on the other; log two wakes on two phones during one sleep; delete on one and edit the same entry on the other; set one person to view only and try to log from their phone; force-quit during a sync. Every result should match section 4. I could not do this: it needs real phones and real iCloud accounts.
2. **Add a backup.** I recommend an automatic copy of the database kept on the phone (for example one per day for two weeks), plus a reminder to export now and then. "Recently deleted" for entries, which another session may be building, covers the single-entry case. Neither exists today, so one wrong sync or one wrong tap has no way back. This is a feature, so it is yours to decide.
3. **Decide what "Delete Naplet's data from iCloud" should do.** If someone removes the app's data in iCloud settings, Apple tells every phone that the data was "purged", and the app then deletes its local copy too. That is what Apple's guidance asks for, and it is the one remaining way to lose a log by a tap in Settings. I left it as it was because changing it is a design decision. I would keep the local copy and ask.
4. **Four security limits remain, three in sharing and reading, one on the server.** They are not fixed, because each needs a design decision. Their details are in the private report only, since this file may be public.
5. **Accessibility.** With VoiceOver or a keyboard the time dials cannot be operated at all, sheets have no Close button, focus is not moved into or out of a sheet, and several controls have no name. Pinch-zoom is switched off. Several text colours are below the usual contrast minimum, some tap targets are small, and animations ignore "Reduce Motion". I fixed only the cheapest parts (names for the day arrows, announced messages, Escape closes a sheet). The rest is design work.
6. **Deleting has no "Are you sure?"**, only a short Undo message, and tapping outside a long form discards it. With "Recently deleted" this matters less; without it, I would add a confirmation.
7. **A save whose answer is lost can be sent twice.** If the phone sends a new entry and the connection drops before the answer arrives, trying again logs it twice. This affects the paired and Home Assistant modes. The fix is for each new entry to carry an id chosen by the screen.
8. **App Store readiness.** Both Info.plist files allow connections to any server without encryption rules (`NSAllowsArbitraryLoads`). Review will ask why; it should be narrowed to local networking, which pairing with your own server needs. Notification texts and the page title still say "Baby Tracker" instead of Naplet. Several messages say "he". The camera permission text is present although scanning is hidden when the app runs on its own. The app asks for permission to send notifications the moment it is first opened, before the person has done anything; Apple prefers that question when a reminder is first switched on. You will need a privacy policy page; "Data Not Collected" is the honest label, since nothing reaches you as the developer. The privacy manifests are now complete as far as I can tell. The iCloud schema must be deployed to production in CloudKit Console before release, which only you can do.
9. **A delete on one phone and an edit on another: who wins depends on timing.** Today an edit made after the delete brings the entry back. That is defensible (nothing is lost) but it should be a decision. It also interacts with "Recently deleted".
10. **Switching iCloud accounts leaves a half-and-half state.** The existing log is not uploaded to the new account (item 20 above), but entries logged afterwards are. The app should ask "Upload this log to this iCloud account?" once.
11. **On the server, the number of a deleted entry can be given to the next new entry.** A screen that is behind could then delete the wrong entry. Edits are now protected by item 5; deletes are not. The phone is not affected (its ids are random).
12. **Things the earlier review left open that are still open**: items 1, 4, 5, 6, 8, 10 and 11 in `docs/REVIEW-1.13.1.md`. That document also says the add-on's watchdog was switched on, but `baby_tracker/config.yaml` has no `watchdog:` line, so nothing restarts the add-on if it stops. Item 12 (no tests for the screens) is now answered by the browser tests.
13. **Smaller things.** Two sleeps can run at once. On the server, plan settings and the food list are still saved whole, so two people editing them at the same time can overwrite each other (through iCloud they are merged). A phone that once synced and is then signed out of iCloud never removes children deleted 30 days ago. The 30-day removal on the server trusts the Raspberry Pi's clock. History puts every loaded row on the page, which was fine at 4,000 rows but will slow down if someone taps "Show older" a hundred times. The phone's copy of the server logic differs from the server in a number of small ways that do not affect your data.
14. **No tests run by themselves.** A GitHub Action could run the server tests and the browser tests on every push. The phone tests need a Mac, or the Linux stand-in I used (section 5), which I can add to the repository if you want it.

## 4. Changes in behaviour

Everything not listed here works as before.

**When two people use the log**

- Stop, Awake and Back asleep from a screen that is behind are applied to the latest version of the entry instead of overwriting it. If someone else already ended it, you see "Someone else already ended this. Nothing was changed."
- An edit form for an entry that someone changed while the form was open is not saved. You see "Someone else just changed this. It has been updated here: check it and try again."
- Through iCloud, changes to the same entry from two phones are combined (see fix 6) instead of the later phone winning outright.
- A second tap on Save or Start is ignored while the first is being saved. The Start timer sheet closes once the timer is saved.
- If two people share the same child with you, the second invitation is refused.

**Deleted children, sharing, accounts**

- A child deleted 30 days ago disappears from a phone only after that phone has synced with iCloud, so it can linger on a phone that is offline. The widget never removes anything.
- In a log you may only view, a change you make is undone after iCloud confirms it cannot be saved, and a message says so.
- Signing out of iCloud keeps what the phone knows about iCloud's copies, so signing in again does not upload everything afresh.
- Signing in with a different iCloud account does not upload the existing log to it by itself.
- After a reset of encrypted iCloud data, the phone uploads its log again instead of deleting it.
- Records from other phones that fail the new checks are skipped.

**Screens**

- A tap that could not be saved always shows a message. A first load that fails shows a card with "Try again".
- History shows everything in the period, not only the newest 2,000 entries, and "Show older" keeps your place. Each time you open History it starts at the last week, and Summary starts at today.
- Editing keeps the seconds of a time you did not touch and the exact weight, length, temperature or amount you did not retype.
- Entries logged at the very same moment are listed in a fixed order.
- In the app on its own, Settings no longer says the data is on your Home Assistant server, "Scan handwritten notes" is hidden there, and the import template opens as a file to save.
- With nobody signed in to iCloud, the iCloud line in Settings says so instead of counting waiting changes.
- Escape closes a sheet. Messages at the bottom of the screen are announced by VoiceOver.

**Under the hood, visible only to other software**

- Changing an entry accepts `seen` (the entry's `updated_at` as the screen had it) and answers 409 when the entry has changed since. `updated_at` now always increases. The screens no longer send the child with an edit, and the phone refuses to move an entry to another child.
- The phone uploads waiting changes when the app goes to the background, instead of a couple of seconds later only.
- The widget opens the database read-only.
- Exports made on the phone are cleaned up afterwards and are written in the background.
- Add-on version 1.15.2, app build 9.

**iCloud schema.** No iCloud field was added or changed and the schema-seed value in `CloudSync.swift` is still `ok-1`. The merge needs to remember the version iCloud last held; that is kept in one new column of the phone's own database (`sync_meta.base`), which never leaves the phone. Entries uploaded before the update have no remembered version, so for each of them the first conflict after the update is still settled the old way (the later change wins); after its next upload it is merged.

## 5. How each fix was checked

I have marked every fix above. This is what the letters mean, with the result from this review's own runs.

| | What it is | Result |
|---|---|---|
| **P** | The server's tests, `python3 -m unittest discover -s baby_tracker/tests`. They start the real server and send it requests, including twelve saves of one entry at the same instant. | 61 tests pass, one is skipped in this environment. There were 52. |
| **S** | The phone's logic tests, `ios/tests/main.swift`: the real Swift code for the database, the request handling and the merge rules, with two or three "phones" exchanging records. | 115 checks pass. There were 70. They pass on your Mac (`sh ios/tests/run.sh`) against Apple's real CloudKit types, and on Linux with a small stand-in for those types, which is where I ran them while working. |
| **U** | An upgrade test: the previous version (build 8) creates a log with 300 entries, marks them as uploaded and leaves three changes waiting; the new version then opens that same database file. | 13 checks pass. Nothing is lost, the waiting changes are still waiting, and merging works afterwards. Linux only, not in the repository. |
| **B** | Browser tests, `node baby_tracker/tests/browser/ui.test.js`: the real screens in Chromium against the real server, with two pages acting as two phones. | 28 checks pass. New in this review. |
| **Q** | The old and new day queries run side by side on a copy of a 78,000-entry log. | Same rows in 3,000 random comparisons; timings as in fix 30. |
| **M** | On your Mac: the app and widget built with Xcode 27.3 for the Simulator, and the app run in a Simulator I created, with a test script added to that installed copy only, calling the real screens and the real on-phone database. | Builds with no errors. In the app: a save from a screen that is behind is refused and the other person's wake is kept; 30,000 entries import in 2.0 seconds and importing them again adds nothing; History lists the week and "Show older" adds one; Settings shows the new texts; the import template and a 3.4 MB export open the share sheet and leave the screen in place. No crash and no database error in the Simulator's log. |
| **R** | Read only. I read the code and reasoned about it, and nothing ran it. | See below. |

To confirm that the new tests really test the fixes, I removed three of the fixes again in a scratch copy (the zone check of fix 13, the merge of fix 6, and the version check of fix 5). Six of the new checks then failed, as they should.

**What rests on reading alone.** The file that talks to Apple's sync engine, `ios/BabyTracker/Local/CloudSync.swift`, was largely rewritten. It compiles and the app runs with it, but everything in it that needs an iCloud account has never been executed. The rules it calls into are tested (S), but these parts of fixes are not: removing deleted children only after a successful fetch (1), recognising an iCloud data reset (2), retrying a failed batch and fetching again (3), handling refused deletes (9), the view-only message (17), the account check (20), the locking (27), and the upload when the app goes to the background. The same is true of the widget's data reader and the reminders (16, 18), the app's start (4), and the export and import-template handling in the app's screen. Nothing in this review has run against real iCloud.

**What the Mac run did not cover.** Real iCloud, as said. The widget on a Home Screen and notifications, which need taps. Taps by a person in general: the test script called the screens' own functions. And the handling of damaged records inside the app: my step that would have put damaged records into the Simulator's test database was refused by the permission system of the tool I work in, so that fix (16) rests on the logic tests and the browser tests.

**One open question was settled there.** I had not been able to tell whether the app's built-in page viewer applies the rule against scripts written into a page. It does: with the copy of the rule inside the page removed, such a script still did not run. The copy inside the page stays as a second line of defence.

## 6. Where this could collide with the undo and "Recently deleted" work

If the other session is adding undo and "Recently deleted" for entries, it will touch the same places. None of my changes block it, but these need care when the branches meet:

- **`SyncStore.swift`**: the table list, `apply` (now one transaction, with the checks on arriving records and the merge) and `merge`. A new "deleted at" value for entries must be added to the merge rules, and its time must pass the new range check.
- **`LocalAPI.swift`** and **`server.py`**: deleting an entry, and the day query, which is now three lookups joined together. If entries get a "deleted" marker, each of the three lookups must skip deleted entries, and the two new indexes may need it too.
- **`app.js`**: `remove()`, the Undo message and `save()`. Saves now carry the version they were made from, and Undo re-creates the entry under its own child; an undo that restores instead of re-creating should replace that.
- **Delete against edit between phones** (item 9 in section 3) should be decided together with that feature.
- **iCloud**: a "deleted at" value for entries would be a new iCloud field. That is permanent once deployed and needs a new schema-seed value. This review added none.

## 7. What I looked at and found sound

So that the list above is not the whole picture: every stored value is put into iCloud's encrypted fields, and only the time of the last change is stored in the clear. A share is never public; people are invited by name. The bridge between the screens and the phone's database answers only the app's own bundled page. The pairing token is kept in the Keychain and the pairing pins the server's certificate. The database file is protected until the phone is first unlocked. The server's earlier fixes (version 1.13.1) are still in place. The design of the sync, with database triggers that queue every change so that nothing depends on the app remembering to do it, is a good one and I kept it.

## 8. Added after the review: undo, Recently deleted, backups, VoiceOver and the flow of the screens

This work is on the branch `claude/relaxed-noether-mcwlpw`, which starts from the end of `review-2.0`. It is add-on 1.16.0 and app build 10. On 23 December, at Jeremy's request, the branch (with the review's fixes under it) was merged into `main` as a fast-forward to commit `0bea4d2`, after that commit had been installed on his own phone as a development build and he had looked at it there. The same day Jeremy deployed the new field to the production schema in CloudKit Console and then uploaded build 10, made from that commit, to TestFlight; he reports that the upload succeeded. The order matters: without the field in production, the real iCloud refuses an entry that was deleted. Sync between two phones on build 10 has not been checked yet. `baby_tracker/CHANGELOG.md` lists every change in behaviour.

**This branch adds one iCloud field, and that is permanent.** An entry's "deleted at" time is stored in iCloud as the encrypted field `v_deleted_at` of the Entry record. The schema-seed value in `CloudSync.swift` is therefore now `ok-2`. Before a build from this branch goes to TestFlight, a build installed from Xcode has to run once (that teaches the development iCloud the field), and the schema then has to be deployed to production in CloudKit Console. Once deployed, a field cannot be removed. The branch `review-2.0` does not have this field and can still be released by itself first.

**Undo and Recently deleted.**
- Deleting an entry marks it instead of removing it. It is hidden everywhere at once (Home, History, Summary, the widget, reminders, exports, the Home Assistant sensors) and kept for 30 days. History has a "Recently deleted" button that lists the deleted entries with a Restore button each.
- Undo after a delete restores the same entry instead of logging a copy. Saving an edit offers Undo, which puts the entry back as it was, unless someone changed it in between.
- The server and the phone answer the same three requests, so the screens work in both.
- Roles: what a person may delete they may restore. This is enforced on the phone in the same place as the other sharing rules.
- This settles item 9 of section 3. A delete now travels between phones as a change. If one phone deletes an entry while another edits it, the entry stays deleted and the edit is kept inside it. It also makes item 6 less pressing, and item 11 unlikely, because a deleted entry keeps its number for 30 days.
- After 30 days the entry is removed for good by the server, or on phones by the phone of the person who owns the log, and only when that phone has just synced (the same rule as for deleted children).
- **Every phone needs the new build.** A phone on an older build keeps showing entries that were deleted on an updated phone, and deletes at once with no way back.

**A daily backup on the phone.** This is item 2 of section 3.
- Once a day, when the app is opened, it saves a complete copy of its database next to the original and reads the copy back before keeping it. It keeps the newest 7 daily copies and the first copy of each of the last 5 weeks. A copy is also saved before joining a shared log, before a restore, and on request.
- Settings > Data > Backups on this iPhone lists the copies. Tapping one shows what restoring it would bring back, child by child, before anything is changed.
- Restoring never replaces the database. It puts back entries and appointments that are in the copy and no longer exist, and a child that is gone with them, as ordinary changes that then sync to the other phones. Everything logged since stays. On request it also puts changed entries back as they were.
- The copies stay on the phone. They protect against a mistake or a fault that sync spreads to every phone. They do not protect against losing the phone: for that there is iCloud and the iPhone's own backup. Sending a copy to your own server is still open.
- A child that someone else shared and has since stopped sharing is not restored from a copy and is removed from the copies. Restoring a shared log needs full access.

**One of the security limits is closed.** A deleted child's entries, appointments and export are no longer given out to direct requests, on the server and on the phone. Three remain. Their details stay in the private report.

**VoiceOver and keyboard.**
- Every button, field and switch has a name and says its state. The time wheels, which could only be dragged, are adjustable controls: a swipe up or down in VoiceOver, or the arrow keys, changes the hour, minute or day.
- A sheet or a question takes the focus, keeps it, and gives it back to what opened it. The page behind cannot be reached while it is open. Every sheet has a Close button.
- Messages such as "Bottle saved", "Undo is available" and "Enter an amount" are read out. A message with Undo stays while its button has the focus.
- Home and Plan used to rebuild themselves every 20 seconds, which sends a screen reader back to the top. They now change only what differs.
- Each trend chart has a sentence with its range, lowest, highest, average and today's value.
- Colours were adjusted so that text and outlines reach the contrast they need in both themes. Small controls take a tap on a 44-point area, the page can be pinched larger, and animations stop when the phone asks for reduced motion.
- **This has not been tried with VoiceOver on a real iPhone.** It was checked with an automated checker (axe-core) on every screen and sheet in both themes, and by reading the names and roles that the browser hands to a screen reader. Those checks find missing names, wrong roles, lost focus and low contrast. They cannot tell whether the order and the wording feel right when listened to. Someone should spend ten minutes with VoiceOver on before this is called done.

**The flow of the screens.** These change where things are, not what is stored. `baby_tracker/CHANGELOG.md` has the full list.
- Home is now: what is in progress, the Log buttons, then reminders and the next appointment, then Today. The buttons no longer move when a reminder card appears. Bottle, Diaper and Sleep are larger buttons that also say how long it has been, so the separate "Since last" section is gone. The Bottle button counts from the last bottle; the tile it replaces counted from the last feed of either kind.
- A new bottle starts with the last bottle's amount and contents, and the first chip is "Same as last". This saves typing, and it means a different amount has to be corrected before saving.
- A diaper shows the colours only for Dirty or Both.
- A form that was changed asks before it is closed by a tap outside, a swipe, the x or Escape.
- Undo stays for 8 seconds instead of 5.
- The dot in the corner can be tapped and says the state in words. In the iPhone app it is amber while changes wait for iCloud.
- "Start today's plan" offers a wake-up logged today, or the time set by hand last time, as a one-tap start.
- Summary leaves out the Tummy time tile when none was logged in the last month.
- Settings opens as a menu of four lines (Family and sharing, Units and calories, Reminders, Data and backups), each with its own page.
- The page behind an open form, list or question no longer scrolls. The lock was on an element that is not the one the screen scrolls, so it did nothing; you saw this on your phone.
- One fault found on the way and fixed: an entry tapped in History right after someone else changed it could open an older copy, and saving was then refused.

**A second pet feeding.** Settings has a new field for the pet: a number of hours after the first feeding, for example 12. Once the morning feeding is marked fed, Home shows a "Feed … again" card that many hours later, and the iPhone app sends a notification then and an hour later. It counts from when Fed was tapped. The setting and the mark are stored inside the existing pet reminder, so this adds no iCloud field. With the reminder shared, "add only" can mark the second feeding but not change the hours. The rule for when it is due is tested on Linux and on the Mac. The code that hands the notification to iOS compiles on the Mac and has not been seen to fire.

**How this was checked.**

| What | Result |
|---|---|
| Server tests | 70 pass (61 before), 1 skipped as before. |
| Phone logic tests, on Linux with a stand-in for Apple's iCloud types | 186 checks pass (115 before). They cover deleting and restoring, the roles, the 30-day removal, a delete and an edit meeting from two phones, and the backups: making, keeping, looking, restoring, and what is refused; and when the pet's second feeding is due. On the Mac the same 186 checks pass (commit `f03049f`). |
| Build on the Mac | The app and its widget build for the Simulator with Xcode 27.3, signed ad hoc, in a separate worktree. The app starts in a Simulator made for this and shows the Welcome screen of the on-phone log; its log shows no error from the app's own code. |
| On Jeremy's phone | Commit `f03049f` was built for the phone with his signing settings and installed by him with one command. The phone reports Naplet 2.0, build 10. A build installed this way uses Apple's development iCloud, so this phone does not sync with the family's phones until a TestFlight build replaces it. Jeremy reports that Settings says the log is backed up to iCloud, and that the page behind an open sheet could be scrolled, which is fixed since. Nothing else on the phone has been checked. |
| Upgrade test: a database made by build 8 opened by this code | 13 checks pass. |
| Browser tests of the screens | `ui.test.js` 28, `bin.test.js` 13 (undo and Recently deleted), `backup.test.js` 11 (the backup screens, with the phone's answers stood in for), `flow.test.js` 74 (the flow changes, the Settings menu, the scroll lock and the pet's second feeding), `a11y.test.js` 67 in the light theme and 67 in the dark (screen reader and keyboard use, with axe-core). |

**What is not checked.** Everything section 5 lists as unchecked still is: real iCloud, the widget on a Home Screen, notifications, and taps by a person. In addition: VoiceOver itself, as said above. The daily backup's trigger (the app coming to the front), the copy made when joining a shared log, and the scheduling of the pet's second notification now compile on the Mac, but they have not run with data: the Simulator cannot be tapped from the command line, so the app was only started there, not used. The backup itself has not run on an iPhone, only on Linux and in the phone tests. Restoring from a copy on one phone and watching the entries arrive on another needs two real phones.
