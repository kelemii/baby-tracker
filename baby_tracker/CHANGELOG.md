## 1.25.1
Add-on only.

- Updates are quicker: Home Assistant downloads a ready-made image instead of building the add-on on your device.
- 32-bit ARM (armv7) is no longer offered: Home Assistant has dropped it.

## 1.25.0
iPhone app: build 20.

- **iPhone: the same app, wherever the log is.** With the log on your own server, Naplet now shows its own screens and only reads from and writes to the server, instead of opening the add-on's web pages. It still needs a connection to the server, and keeps no copy. What differs is only what depends on where the log is: iCloud, sharing through it and the copies kept on the iPhone belong to a log on the phone, scanning handwritten notes to one on a server.
- If the app is newer than the add-on and something needs the newer one, it says to update the add-on in Home Assistant. The add-on now tells the app its version.
- Without a connection the last log stays on screen, with a line saying from when it is. If a change got no answer, it says to check whether it was saved.
- **iPhone: iCloud can be switched off**, under Settings, Data and backups, and on the first screen before a child is added. It is on unless you switch it off, and is a setting of this iPhone only. Off, the log stays on this iPhone: nothing is sent to iCloud or fetched from it, so sharing stops, and a log someone shares with you can only be viewed. Nothing is deleted from iCloud. Switched on again, what was logged here and what is new in iCloud are put together. The app explains this before it switches off.
- "Keep my server up to date" is still there for a log on the phone, with iCloud on or off.
- After this update the app may show the first child again, and asks again before the first photo is scanned.

## 1.24.0
iPhone app: build 19.

- **Solids is a large button on Home**, with how long ago the last were and what was eaten, like Bottle, Diaper and Sleep. The large buttons are two rows: Nursing and Bottle over Solids, Diaper and Sleep, or two and two when Nursing is off for the child.
- **Touch and hold a large button to log right away**, for now, with Undo. Bottle offers the last two that differ in contents or amount, Solids the 5 most common foods with the portion and calories of last time, Diaper wet, dirty or both, Sleep starts a sleep, and Nursing starts on the left or right. A tap opens the form as before. On a computer, right-click; for VoiceOver and the keyboard there is a "Quick options" button after each one.
- **Settings has a new page, Quick options**, for the child that is open: two bottles of your choice instead of the last two, and for Solids the latest 5 or up to 10 foods you pick from those logged. Everyone who shares the log gets the same.

## 1.23.0
iPhone app: build 18.

- **iPhone: choose what shows on the Lock Screen**, under Settings, Reminders. Sleep and nursing each have a switch, and for sleep you set between which times it has to start to be shown (7 PM and 6 AM unless you change it). A timer that is running follows the change right away. It is a setting of this phone only, and doesn't change which day a sleep counts for. If Live Activities are turned off for Naplet in iPhone Settings, it says so there.
- Fix: a new night wake you are entering for a running sleep is no longer lost when you correct or remove another wake before pressing **Add wake**, or when a change is refused.
- Closing that sheet, or tapping **Awake**, **Back asleep** or **Stop** in it, asks first if you set a time for a new wake and haven't added it.

## 1.22.0
iPhone app: build 17.

- **Last night's sleep counts for today, from bedtime on**, not only from midnight, and no longer for the evening before. That is a sleep that starts at 7 PM or later, or from 5 PM if it runs past midnight. Night wakes are still left out. This applies to Home, the Summary tab with its averages, the summary for the doctor and the Home Assistant sensor `sleep_today`, also for days in the past, so those figures change.
- **iPhone: the sleep on the Lock Screen has Awake and Back asleep instead of Stop**, so a stray touch can't end the night. Awake logs a night wake. End the sleep in the app or with Siri.
- iPhone: only a sleep that starts between 7 PM and 6 AM is shown there, not a nap. Nursing is as before.
- iPhone: iOS ends that display after 8 hours. Opening the app or tapping Awake or Back asleep now starts it again, if it is over an hour old. If neither happens for 8 hours it still stops, until you open the app; the timer goes on.

## 1.21.0
iPhone app: build 16.

- **Summary for the doctor**, on the Summary tab and in the list of appointments: what was logged between two days, to share as a PDF from the iPhone app or to print or save as a PDF from a browser. Choose the last 7, 14 or 30 days, the days since the last visit, or any two dates up to a year apart.
- It has averages per day for feeding, diapers and sleep, a table by day (by week for more than a month), growth, temperatures, medicines, vaccines and milestones. Any part can be left out. Averages count only complete days with something logged, and say how many.
- Notes people wrote are left out unless you ask for them. The summary lists what was logged and does not judge it.
- An iPhone app paired with the add-on needs build 16 to share the PDF; an older one says to update. The add-on still goes first (see 1.20.0).
- **iPhone: log with Siri or Shortcuts.** Bottles, diapers and pumping, and starting and stopping sleep and nursing, for example "Start sleep in Naplet". With several children it asks which one, and it asks again before logging an unusually large amount. What is switched off for a child is refused.
- **iPhone: a running sleep or nursing on the Lock Screen** and in the Dynamic Island, with buttons to stop it or change sides. It shows the child's name there. iOS ends the display after 8 hours; the timer goes on. If the timer is stopped on another phone, the display follows the next time this app runs. It can be turned off for Naplet in iPhone Settings.
- **Scanning handwritten notes asks first**, once on each phone or browser, before a photo is sent to Anthropic. You can take that back on the scan screen.
- **iPhone: notifications are asked for when you first switch a reminder on**, set a pet feeding time, tap Allow under Settings > Reminders or join a log someone shares with you, no longer each time the app opens. The app also asks when someone who had notifications opens it on a new iPhone, and when a medicine reminder someone else switched on applies to this iPhone. Until then no reminders are sent, and Settings says so.
- iPhone: the widget's times are read out in words, its small text has more contrast, and the screen for a server that can't be reached scrolls when text is set large.
- iPhone fix: the rinse, next feed, medicine and second pet feeding reminders count hours, so they no longer come early or late after a flight or when the clocks change.
- iPhone fix: medicine reminders come for every child, not only for the one open in the app.
- Fix: two changes to the same entry at the same moment can no longer overwrite each other on the iPhone, nor can a change to the settings (plan, medicine limits, units, pet) and one arriving from iCloud. On the add-on, two phones changing two settings at the same moment are both kept. And starting a sleep or nursing in two places at once makes one timer.
- Fix: moving a past nursing or sleep to a later time can no longer make it end in the future.
- Fix: averages count from the first day with a feed, diaper, sleep or pumping. A milestone, vaccine or weight entered for an earlier day made them too low.
- Fix: a medicine limit set on another phone while the form is open is used; History shows vaccines and milestones under their own day in any time zone; CSV import adds up a side that is named twice.
- The iPhone app calls itself Naplet throughout, and the sleep screens no longer say "he".
- iPhone: the app and the widget no longer ask iOS for an exception that allows any connection, only for ones on the local network. Which servers can be paired does not change: one with a self-signed certificate works by its IP address or a .local name, not by a full domain name.

## 1.20.0
iPhone app: build 15.

**Update the add-on before the phones.** An older add-on skips vaccines and milestones that a phone sends it, and the phone does not send them again by itself (see 1.18.0 for what to do then).

- **Vaccine records**, under More on Home: name, dose, date, provider, lot number and a note. Several from one visit can be entered in a row; the day and the provider stay filled in. The app has no vaccine schedule and does not say what is due. Keep the official record too.
- **Milestones**, also under More: pick one or type your own, with the date it happened. The list shows how old the baby was. The app does not say when anything is expected.
- Both have a day and no time, and it stays the same day in another time zone. In History they are under that day, with the Other filter, and they can be edited, deleted and restored like any entry.
- Import and export: both are in the CSV export and are read back. The import template has two new columns, provider and lot, and an example of each; files made from the old template still work.
- iCloud needs no new field. A phone on an older build shows them under a plain name without details, and can't edit them.

## 1.19.0
iPhone app: build 14.

**Update the add-on before the phones** (see 1.18.0).

- **When a medicine was last given.** Home lists each medicine given in the last day with how long ago, the dose and who logged it. The medicine form shows the same for the medicine you name, and has a button for each one given in the last 30 days. The dose is left for you to type.
- **"No sooner than every X hours", if you want it.** You type the number, from the label or your doctor; the app never suggests one. It is kept per baby and medicine and applies for everyone who uses the log. When a dose is logged sooner than that, the app says when the other one was and asks first. You can still log it. This also covers a dose that is added late.
- **An optional reminder when that time has passed**, per medicine, from the iPhone app. Each phone can turn medicine reminders off under Settings > Reminders. The notification says how long it has been since the last dose that phone knows of. It does not say that a dose is due.
- **How fresh the times are.** The medicine list and form say when the iPhone last heard from iCloud, or when the screen last reached the server, and point it out when that is more than 30 minutes ago or there is no connection. A dose logged on another phone since then is not there yet, so the app cannot warn about it.
- Someone who may only add entries is warned by a limit but can't change it.
- iCloud needs no new field. A phone on an older build ignores the limits and does not warn: update every phone in the family.

## 1.18.0
iPhone app: build 13.

**Update the add-on before the phones.** An add-on older than this version skips nursing and pumping entries that a phone sends it, and the phone does not send them again by itself. If that happened, switch **Keep my server up to date** off and on: the phone then sends the whole log.

- **Nursing.** A timer with a left and a right side: tap the other side to switch, or the one in use to pause. Home shows the total and each side while it runs, and afterwards how long ago it was and which side was last. A nursing can also be logged afterwards, with the minutes on each side, and every entry can be edited.
- **Pumping.** An amount for each side, or only the total, with an optional length.
- **A switch for each, per baby**, under Settings > Edit next to the baby. Both are on to begin with. Off hides the button on Home for everyone who uses that baby's log; what was logged stays and still counts.
- **Home has four large buttons** (Nursing, Bottle, Diaper, Sleep), two to a row, and Pumping is in the row under them. With both switched off, Home is as it was.
- Nursing counts as a feed: in Today, History's Feeds filter, Summary, the day plan, the widget and the next-feed reminder, which now counts from the last bottle or nursing. Pumping does not count as a feed. The rinse reminder still follows bottles only.
- **Calories:** how much milk nursing gives is not known, so on a day with any nursing the calorie target is not shown, in the app and in the Home Assistant sensor.
- Home Assistant: new sensors for nursing today (minutes, per side) and pumped today (volume, per side). "Last feed" and "feeds today" include nursing.
- **Import and export:** both kinds are in the CSV export and are read back. Breastfeeding and pumping rows of an import file, which used to be skipped, are now read; the template has examples. A bottle of breast milk stays a bottle.
- iPhone app with sharing: someone who may only add entries can switch sides and stop a nursing that someone else started, as with a sleep. If two phones change a running nursing at the same moment, both changes are kept.
- A phone on an older build shows these entries under a plain name without details, can't edit them, and doesn't count them. Update every phone in the family.
- Not covered: photos of paper notes are still read without nursing and pumping. iCloud needs no new field.

## 1.17.0
iPhone app: build 12.

- **The iPhone app can keep your own server up to date.** A phone that uses Naplet on its own (the log on the iPhone and in iCloud) and is paired with your Home Assistant server has a new switch: **Settings > Data and backups > Keep my server up to date**. With it on, the phone sends the server every change: what is logged on that phone, and what arrives from the family's other phones through iCloud. The Home Assistant sensors and the screens inside Home Assistant then follow what the phones log.
- It sends while the app is open and as you leave it, whenever the phone can reach the server (at home, or away with the VPN on). When it can't, the changes wait on the phone, and the line under the switch says how many. One phone with the switch on is enough; more than one does no harm.
- The first time, the whole log is sent. Entries the phone once copied from the server are recognised and not added a second time, and so are identical entries logged in both places.
- It goes one way: the server gets a copy of the phones' log. What is logged inside Home Assistant does not travel to the phones by itself; **Copy my server's log** still brings it over, and no longer brings back as new what the server got from a phone.
- A deleted entry or child arrives as deleted, and can be restored for 30 days on either side. The phone never tells the server to remove an entry or a child for good. If a log that was shared with a phone is taken away from it, the server keeps what it has.
- Not covered: entries that were removed for good on the phones before the switch was first turned on stay on the server.
- A phone that is not paired can be paired for this without leaving its own log: open a setup link from Home Assistant on it and choose **Keep the log here and update** the server.
- The add-on needs this version (1.17.0) for the switch to work; with an older add-on the line under the switch says so.

## 1.16.1
iPhone app: build 11.

- **Time dials: a second swipe no longer goes wrong.** A dial could jump or stop following the finger when it was swiped again while still turning, or just after it had stopped. The dials are now moved by the app itself instead of by the screen's own scrolling, so a finger always takes a dial over from wherever it is. A second flick the same way adds to the first; a finger put on a turning dial stops it; a tap on a turning dial only stops it, and a tap on a still one brings that number to the middle, as before. Hours and minutes still go round.
- Time dials: "Now" followed straight away by "Done" saves the time now. It could save a time the dials were only passing on their way there.
- **Settings shows the babies and the units on the tab itself.** Under them is the menu, now with Sharing (in the iPhone app) or Phone app (inside Home Assistant), Calories, Reminders, and Data and backups. Nothing was removed: "Units and calories" became the units on the tab and a Calories page, and "Family and sharing" became the babies on the tab and a Sharing page.
- **Summary: no tile stands beside an empty space.** With five tiles the last one, Sleep, takes the whole row, with its details to the right of the figure. With six (a baby with tummy time) they stand two to a row as before.

## 1.16.0
iPhone app: build 10.

**Undo, and Recently deleted**
- **Deleting an entry no longer removes it at once.** It disappears from Home, History, Summary, the widget, exports and the Home Assistant sensors straight away, and is kept for 30 days. After that it is removed for good.
- **History has a "Recently deleted" button** (at the bottom, when there is something in it). It lists the deleted entries of the baby on screen, newest first, with how many days each is still kept, and a Restore button.
- **Undo after deleting brings back the same entry.** It used to log a new copy, which other phones saw as one entry deleted and another added.
- **Undo after an edit.** Saving a change to an entry now shows "saved · Undo" for a few seconds; Undo puts the entry back as it was. If someone else changed the entry in between, Undo is refused and you see their version.
- Importing a file adds an entry again if the one it matches was deleted.
- iPhone app with sharing: what you may delete you may also restore. Full access: anything. "Add only": only what that person added. "View only": nothing; the list is shown without Restore buttons.
- iPhone app with iCloud: a delete now travels to the other phones as a change to the entry. If one phone deletes an entry while another, not knowing, edits it, the entry stays deleted and the edit is kept inside it, so Restore gives the edited entry.
- **Every phone needs this version.** A phone still on an older build keeps showing entries that were deleted on an updated phone, and an entry deleted on the older phone is removed at once, with no Recently deleted. iCloud gains one new field for this ("deleted at" on an entry), which has to be deployed in CloudKit Console before the build goes to TestFlight.
- A baby that was deleted no longer gives out its entries, appointments or export file to a request that asks for them by number; they are back when the baby is restored.

**Backups on the iPhone** (the app used on its own; inside Home Assistant the server's backups already cover this)
- **The app saves a copy of the whole log on the iPhone once a day**, when you open it. The last 7 days are kept, and one copy a week for 5 weeks. The copies stay on the phone and are never sent anywhere. They are part of the iPhone's own backup and go when the app is deleted.
- **Settings > Data and backups > Backups on this iPhone** lists the copies, with "Back up now". Tapping a copy shows, child by child, what restoring it would bring back.
- **Restoring never replaces the log.** It brings back entries and appointments that are in the copy and no longer exist, and a child that is gone with them. Everything logged since stays. Entries in Recently deleted are left there. If you tick the box, entries that were changed since are also put back as they were. A copy of the log as it is now is saved first.
- What a restore brings back is uploaded to iCloud like any other change, so the other phones get it too.
- A copy is also saved before you join a log someone shares with you.
- A child that someone else shared with you and has since stopped sharing is not restored from a copy, and is removed from the copies. Restoring a log that is shared with you needs full access.
- This does not protect against losing the phone: for that the log is in iCloud (when iCloud is on) and in the iPhone's own backup.

**Home and the forms** (what you tap is in a different place; what gets logged is the same, except where it says so)
- **The Log buttons stay where they are.** Home is now: what is in progress, then the Log buttons, then the reminder cards (rinse the bottle, feed the pet) and the next appointment, then Today. A reminder card appearing or going no longer moves the buttons under your thumb.
- **Bottle, Diaper and Sleep are three larger buttons that also say how long it has been**, with the time and what it was. The separate "Since last" section is gone; its three tiles did the same as these buttons. Solids, Growth, Medicine and More are one row under them. So the order of the buttons changed: Diaper and Sleep moved up beside Bottle.
- The Bottle button counts from the last bottle. The tile it replaces counted from the last feed of either kind, so after a solids meal it showed the meal. The Sleep button says "awake since" or "asleep since".
- **A new bottle starts as the last one**: the amount and the contents of the last bottle logged for that baby (by anyone) are filled in, and the first amount chip is "Same as last". Before, the amount was empty and the contents were the last ones chosen on this phone. Check the amount before saving if this bottle was different.
- **A diaper shows the colours only for Dirty or Both.** A colour chosen before switching back to Wet or Dry is not saved. An older wet diaper that already has a colour still shows and keeps it.
- **A form you have typed in is not lost to a slip.** Tapping outside it, swiping it down, the x or Escape now asks "Close without saving what you entered?" with Keep editing and Discard. A form you have not changed closes as before, and so does the Cancel button.
- **Undo stays for 8 seconds** instead of 5. A message that appears while a form or a question is open is shown at the top of the screen, clear of the buttons.
- **The dot in the top corner can be tapped.** It says "Up to date" and when that was last checked, or that the last change did not get through. In the iPhone app it says what iCloud is doing ("Backed up to iCloud at…", "Waiting to upload 2 changes…") and is amber while changes are waiting or iCloud has a problem.
- **Plan, "Start today's plan"**: when a wake-up was logged today that did not start the day by itself (before 4 AM, or after a sleep shorter than two hours), a "Woke at…" button starts the plan at that time in one tap. Otherwise, if you set the start by hand on an earlier day, "Same as last time" offers that time.
- **Summary leaves out the Tummy time tile** for a baby with no tummy time in the last month, instead of showing "0m".
- **Settings opens as a short menu**: Family and sharing (babies, sharing, your name, the iPhone app), Units and calories, Reminders (pet, notifications) and Data and backups (import, export, backups, where the log is kept). Each line says what is set and opens its own page; "Settings" at the top of a page, or the Settings tab, leads back. Everything that was in Settings is still there.
- **The page behind an open form no longer scrolls.** Before, a finger on the dimmed part, or on a short form, moved the screen underneath. This holds for every form, list and question that opens over a screen.
- Tapping an entry in History right after someone else changed it opens their version. It could open an older copy held by Home, and saving was then refused.

**A second pet feeding**
- **Settings > Reminders > Pet has a new field, "Second feeding"**: a number of hours after the first, for example 12. Empty means one feeding a day, as before.
- Once the morning feeding is marked fed, Home shows a **"Feed … again"** card that many hours later, with its own Fed button. It appears 3 hours before it is due, so it can be marked early. It counts from the moment Fed was tapped, not from the morning time: fed at 7:10, due at 7:10 in the evening.
- The iPhone app sends a notification when the second feeding is due, and again an hour later if it has not been marked. It is part of the same "Feed …" switch under Notifications on this phone.
- If nobody marks it, the card stays overnight and goes when the next morning's card appears. If the first feeding was marked so late that the second would run into the next morning, there is no second one that day.
- With the pet reminder shared: "add only" can mark the second feeding fed, but not change the hours; "view only" neither. This uses no new iCloud field. A phone on an older build does not show the second feeding, and when it marks the morning feeding it drops the hours setting from the shared reminder, so it has to be entered again: one more reason for every phone to update.

**VoiceOver and keyboard**
- **The app can be used with VoiceOver.** Every button, field and switch has a name and says its state; the time wheels are adjustable controls (swipe up or down to change the hour, minute or day); sheets and questions take the focus, keep it, and give it back to what opened them; the page behind an open sheet cannot be reached; every sheet has a Close button.
- Messages ("Bottle saved", "Undo is available", "Enter an amount", "Not connected") are read out. A message with Undo stays while its button has the focus.
- Home and Plan no longer rebuild themselves every 20 seconds, which used to send VoiceOver back to the top of the screen. Only what changed is updated.
- Each trend chart has a sentence with its range, lowest, highest, average and today's value.
- Text and outlines have more contrast in both themes (some greys, the blue, red, green and amber are slightly darker or lighter than before), small controls take a tap on a 44-point area, the page can be pinched larger, and animations are off when the phone asks for reduced motion.
- With a keyboard: Tab stays inside an open sheet, Escape closes it, and the arrow keys move the time wheels.
- This was checked with an automated accessibility checker and by reading what the browser hands to a screen reader on every screen and sheet. It has not been tried with VoiceOver on a real iPhone yet.

## 1.15.2
Fixes from a review of the add-on and the iPhone app (`docs/REVIEW-2.0.md`), aimed at never losing or overwriting what someone logged. How you log is unchanged; the changes you may notice are listed here. iPhone app: build 9.

**Two people, one log**
- **A screen that is behind can no longer undo someone else's change.** If one phone logs a night wake and another, still showing the sleep without it, taps Stop, Awake or Back asleep, the tap is now applied to the latest version and the wake is kept. It used to be wiped. If you save an edit form for an entry that someone changed while the form was open, it is not saved: you see "Someone else just changed this", the list shows their version, and you make your change again.
- **Tapping Save or Start twice logs one entry**, not two. The same goes for adding a baby, a food or an appointment.
- **A tap that could not be saved says so** ("Can't reach the server"), in Home Assistant and in the paired app too. Before, most buttons failed without a word.
- iPhone app with iCloud: **changes made on two phones to the same entry are combined.** One adds a note while the other ends the sleep: both are kept. Two wakes logged on two phones in the same night: both are kept. Plan settings changed on two phones are merged setting by setting. Only when both change the very same field does the later change win. Before, the later phone's whole entry replaced the other's.

**Nothing lost**
- iPhone app: **a phone that was switched off for a month can no longer remove a child that was restored in the meantime.** A deleted child is removed for good only by a phone that has just synced, never by the widget.
- iPhone app: **resetting your encrypted iCloud data no longer empties the log on your phones.** The phone keeps its copy and uploads it again.
- iPhone app: a batch of changes from iCloud that could not be saved (for example while the widget was reading) is fetched again instead of being skipped; one damaged entry no longer holds back the others.
- iPhone app: a change is uploaded when you leave the app, so the others see it straight away.
- iPhone app: if you change something in a log you may only view, the change is undone and you are told. It used to stay on your phone only, where nobody else could see it.
- **Editing an entry no longer changes what you didn't touch.** Times keep their seconds, and a weight, length, temperature or bottle amount keeps its exact value (a 3456 g weight shown as "3.5 kg" used to be saved back as 3500 g).
- **Undo after deleting** puts the entry back under the baby it belonged to, also if you switched baby in between.
- iPhone app: an exported file keeps every millisecond, and a note with a line break no longer splits its row.
- Removing a deleted baby for good can no longer overtake a Restore that arrived a moment earlier.

**Years of data**
- **History shows everything.** It used to stop at the newest 2,000 entries of the period on screen (about two months of busy logging); older days looked empty. "Show older" now loads just the extra week and keeps your place on the page.
- Home and Plan refresh every 20 seconds; that no longer reads the baby's whole log each time, on the server (including the Home Assistant sensors) and on the phone. Importing a file reads only the days the file covers.

**Safety**
- iPhone app: entries that arrive from other people's phones are checked like the ones you type. A damaged or made-up one can no longer blank Home or History, stop the app or the widget, or put anything but text on the screen.
- iPhone app: someone you shared one child with cannot change another child, or your units and food list, through that share. "Add only" can no longer be sidestepped with an oddly written request.
- iPhone app: the widget only reads the log; it can no longer change or create the database.

**Smaller things**
- Summary opens on today (it could open on the day the app was last started), and History opens on the last week each time you go to it.
- iPhone app: with nobody signed in to iCloud, Settings says "Sign in to iCloud" instead of counting changes waiting to upload.
- Inside the app on its own, Settings no longer says the data is on your Home Assistant server, "Scan handwritten notes" is hidden (it isn't available there yet), and the import template opens as a file to save.
- iPhone app: an entry can no longer be moved to another child by a change request (the screens never did this).
- Escape closes a form, the day arrows in Summary have names for VoiceOver, and messages at the bottom of the screen are announced.

## 1.15.1
- **Time dials:** a flick now spins them much faster, and the hours and minutes go round (59 is followed by 00, and back the other way).

## 1.15.0
- **Naplet 2.0 for iPhone** no longer needs this add-on: it keeps the log on the phone, backs it up to iCloud and shares it with family. Connecting it to your server is now optional, and it can copy your server's log onto the phone.
- The add-on itself works as before. Its screens are now also the ones built into the app, so they carry a few hidden settings that only appear inside the app.

## 1.14.2
- The iPhone app is now called **Naplet**. The phone pairing screen says so ("Open in Naplet"). Nothing else changes.

## 1.14.1
- **Resume a sleep you stopped.** Open the latest sleep in History and tap **Resume this sleep** (shown when no other sleep is running). If it was stopped only a few minutes ago it just carries on. Otherwise it asks whether he slept the whole time, or woke and is back asleep, in which case the time since it was stopped is logged as a night wake.

## 1.14.0
- **Edit before you import.** Importing a CSV file now has **Review and edit**: every entry in the file is listed, grouped by day, with a tick box. Untick the ones you don't want (or use Select all / Select none), and tap any entry to open it in the same form as in History, where you can change the time, amounts, foods, calories, kind and note. Nothing is saved until you press Import. "Import all now, without reviewing" is still there for large files.
- **Scanned notes use the same list.** Tapping a scanned entry opens its full form (before, you could only retype its text). The **Aa** button next to an entry still lets you retype it the way it is written on paper, which is the quick way to turn a misread line into a different kind of entry.
- **Deleting a baby is safer.** You type the baby's name to confirm. The baby and everything logged for them disappear from the app, Home Assistant sensors included, but are kept for 30 days: **Settings → Babies → Recently deleted → Restore** brings everything back (there is also an Undo right after deleting). After 30 days they are removed for good. Removing one for good sooner (**Remove now**) is only possible from inside Home Assistant, never from the phone app's own connection, so a lost phone can't destroy the log.
- **Log or correct a night wake after it happened.** Tap the running sleep on Home: under **Night wakes** each wake shows its **Woke** and **Back asleep** times, and tapping either one changes it. **Add a wake that already happened** logs one you didn't catch at the time; leave Back asleep unset if he is still awake. The × removes a wake. Times that can't be right (back asleep before waking, overlapping another wake, before the sleep started, in the future) are refused with a message.
- Fixed: when retyping a scanned entry, tapping its Time made the dialog disappear.
- iPhone app (next build): when it was paired with the add-on's own certificate, it now accepts that certificate and no other. If the certificate ever changes (for example after reinstalling the add-on), the app says so and you pair it again.

## 1.13.1
Security and reliability fixes from a review of the whole add-on. Nothing about how you log changes.

- **Fixed: text in a diaper's note or colour could run as code on the Home screen.** The "Last diaper" card showed it without making it safe first. It is now shown as plain text everywhere, and pages no longer run scripts that are written into them at all, so the same mistake elsewhere could not run code either.
- **Fixed: one malformed request could stop the add-on** until it was restarted. Requests with bad or missing values now get a clear error instead of a dropped connection.
- **Fixed: Import dropped the second of two notes written at the same time.** Both are kept now. Rows the server can't accept are counted in the message after importing ("3 rejected") instead of failing the whole import.
- **Export:** times are written to the millisecond, so an exported file imported back into the same baby adds nothing (sleeps started with the timer used to be added a second time). Babies with names outside Western European letters can be exported (it failed before). A note that starts with `=`, `+`, `-` or `@` gets an apostrophe in front in the file, so a spreadsheet shows it as text instead of running it as a formula; Import takes the apostrophe off again.
- **Clock changes:** a baby's age in days was one day short between the spring and autumn clock changes. On the day of a clock change, scanned and imported times were an hour off and the Plan could miss a late-evening appointment.
- **Import** refuses dates that don't exist (31 February used to become 3 March).
- **Only sleep and tummy time can be "in progress".** Anything else saved without an end time is saved as a single moment.
- **Phone app port:** requests sent by a web page on another site are refused, a connection that doesn't present a valid token within 30 seconds is closed, and when a phone has been removed in Home Assistant the app says so and stops retrying (retrying got the whole network locked out for an hour).
- **Scanning:** what the model reads is checked field by field before the app uses it, only real photos are sent, one scan runs at a time and at most 30 an hour.
- **Sensors** keep updating when one stored entry has an unexpected value.
- The add-on's log notes when a phone is paired or removed and when a baby is deleted.
- The image is built from a fixed base image and fixed, verified versions of the scanning library.
- iPhone app (next build): asks before a setup link switches an already paired phone to another server.

## 1.13.0
- **Morning pet feeding reminder** (Settings → Pet): set a time and the pet's name. From 3 hours before, Home shows a "Feed …" card with a **Fed** button; it stays until marked fed that day. The iPhone app (next build) sends a notification at that time and again an hour later, skipped once marked fed, with an on/off switch under Notifications on this phone.
- iPhone widget (next build): while a sleep is running, the small widget, Lock Screen and inline widgets show it ("😴 1h 5m"), and during a night wake show how long he's been awake. Bottles of breast milk show as "Milk".

## 1.12.1
- Scan notes: fixed "That file isn't a photo this browser can open" in the iPhone app. The photo is now read in a way the phone port's security settings allow.

## 1.12.0
- **Scan handwritten notes** (Settings → Scan): photograph a paper log and Claude reads it into entries (bottles, solids, diapers, naps) for you to check, fix and import. Uncertain readings are flagged in amber. Needs an Anthropic API key in the add-on's Configuration tab; about 2–3¢ a scan with the default model.
- Solids: counted portions with no unit scale their calories (1 egg last time → 1½ eggs now).
- iPhone app (next build): camera access for scanning. Until then, choose Photo Library when scanning in the app.

## 1.11.2
- Docs and the tracker's phone setup steps now use the option names shown in Home Assistant (**Phone app access**, **Certificate file**, **Private key file**) instead of their internal names (`direct_access`, etc.), which only appear when editing the configuration as YAML.

## 1.11.1
- Bottle: "Breast milk" is now just "Milk" (in the bottle form, History and the calorie settings). Existing bottles keep their calories.

## 1.11.0
- Sleep: track night wakes without stopping the sleep. The running sleep card has an **Awake** button; tap **Back asleep** when he settles. Stopping during a wake ends the sleep when he woke.
- Sleep details show time asleep vs in bed, how many times he woke, the longest stretch, average time to get back to sleep and total time awake, with a bar of the night and a list of each stretch.
- Past sleeps can be edited or logged with their wakes (Woke / Back asleep times; add or remove wakes).
- Totals (Home, Summary, trends) count actual sleep. Summary shows night wakes, and "longest" is the longest unbroken stretch.
- Home Assistant: `binary_sensor.<name>_sleeping` is off during a night wake (new attributes `night_wakes`, `night_wake`, `awake_since`), `minutes_awake` counts from the wake, and `sleep_today` leaves wakes out.
- Half-width time boxes show the time large with the day underneath, so the time isn't cut off.

## 1.10.2
- Solids: the eaten-share buttons are larger and fill the row; the "Ate" label and the None button are gone (slide to 0% for none).

## 1.10.1
- Solids: the eaten slider moves in 1% steps, and there are ⅔ and ⅓ buttons alongside All / ¾ / ½ / ¼ / None.

## 1.10.0
- Solids: a slider for how much he ate (in 5% steps) alongside the All / ¾ / ½ / ¼ / None buttons. Sliding fills in the Eaten calories; typing Eaten calories moves the slider.
- Solids: with a food picked, Recent foods shrinks to just the picked food plus "Show all". Tap the picked food to remove it.
- Log forms: Delete / Save stay pinned to the bottom of the form, so you don't have to scroll down to save.

## 1.9.1
- Solids: calorie boxes no longer refill themselves while you're typing, so you can delete the whole number and type a new one. Tapping into a calorie box selects the number, so typing replaces it. An Eaten box left empty goes back to "all of it".

## 1.9.0
- Solids: when you edit a logged entry, each food has two calorie boxes: **Served** (what you gave, e.g. the package amount) and **Eaten** (what he actually ate). Eaten matches Served until you change it; the All / ¾ / ½ / ¼ / None buttons fill it in.
- Daily calories, trends and the Home Assistant calories sensor count what was eaten. Recent foods keep suggesting the served calories, so a half-finished snack doesn't change the next suggestion.
- History shows "60 of 80 kcal" when not everything was eaten.

## 1.8.2
- History: solids show the 🥣 icon and solids colour, the same as the Solids button on Home.

## 1.8.1
- New time picker when logging: large scroll wheels for the time, and a row of day buttons (Today, Yesterday and the past week) in place of the full calendar. "Other date" still opens the calendar for older days. "Now" resets to the current time.

## 1.8.0
- The iPhone app (version 1.2) can now send its own reminders: rinse the bottle, bath time and, if you turn it on, next feed. Turn them on or off in the app under Settings → Notifications on this phone.
- The iPhone app's Home Screen widget is now part of the main version.

## 1.7.2
- Plan: logged feeds, solids, naps and baths now match the plan even when they happen well before or after the planned time. A logged item moves to the time it really happened, shows what was planned and what was logged, and a nap shows its real end (or "now" while asleep). Anything logged that doesn't fit a planned item shows as an extra row. The rest of the day's plan doesn't change.

## 1.7.1
- The rinse reminder now says "bottle" instead of "bottles": the sensor is `binary_sensor.<name>_rinse_bottle` (was `_rinse_bottles`), and the Home card reads **Rinse the bottle**. Update any automation that uses the old name.

## 1.7.0
- Bottle-rinse reminder: new `binary_sensor.<name>_rinse_bottles` turns on 1 h 15 min after the last bottle feed. A **Rinse the bottles** card appears on the Home screen at the same time; tap **Done** to turn the reminder off. Logging another bottle restarts the countdown. Change the delay on the Plan tab → Plan settings → Rinse bottles after.

## 1.6.0
- Bottle and Solids are now separate buttons. The log buttons are four to a row.
- Solids: type the food instead of choosing it from a list. Tick **Choose from recent foods** to pick from foods eaten in the last 30 days, most eaten this week first, with a count for each. Pick a rough portion (1 tsp up to ½ cup / 4 oz). Calories fill in from the last time the food was logged, or from the food list; if there are none you're asked for them, but they're optional. They count toward the day's calories.
- Summary: averages per day for the last 7 and 30 days, and trend charts of feeds, diapers and calories per day (tap a bar for details, or show them as a table).
- Every pop-up, including the new delete confirmations, can be swiped down to close.
- Fixed: small hint text wasn't styled because of a stray line in the stylesheet.

## 1.5.2
- Swipe a form down to close it: drag it by the top, or from anywhere when it's scrolled to the top. A short drag springs back.

## 1.5.1
- Feed form: the selected options (Bottle/Solids, formula/breast milk/mixed) and the matching amount shortcut now get a blue outline, like the diaper picker.

## 1.5.0
- iPhone app (in `ios/`): a native app that opens straight into the tracker, without going through Home Assistant.
- New optional **Phone app access** (`direct_access`): an HTTPS-only port for the app. It needs per-phone tokens, uses a pinned self-signed certificate (or your own from `/ssl`), locks out IPs after repeated failed attempts and limits connections.
- New **Settings → Phone app** screen (inside Home Assistant only) to add and remove phones.
- New network guide for UniFi / UDM Pro: `docs/NETWORK.md`.

## 1.4.0
- Appointments: add, edit and delete future appointments (More → Appointments). The Home screen shows the next one, today's appear in the day plan, and `sensor.<name>_next_appointment` reports it to Home Assistant.

## 1.3.0
- Solids: log one or more foods from an editable food list, with calories.
- Calories: estimated for every bottle and solids entry, with today's total compared to an age- and weight-based target on the Home screen, in the Summary and as `sensor.<name>_calories_today`.
- New Plan tab: a day schedule of naps, feeds, solid meals, bath and bedtime, starting from the wake-up, first feed or first diaper change. You can adjust the plan.
- New `binary_sensor.<name>_bath_time` (turns on at 18:30 daily until a bath is logged; the time can be changed) and `sensor.<name>_last_bath`.

## 1.2.1
- The Baby sidebar panel now also appears for non-admin Home Assistant users.

## 1.2.0
- Import from CSV (Settings → Import). Reads the import template or this app's own export, shows a preview first, and skips duplicates.

## 1.1.0
- Removed breastfeeding and pumping.
- Added Home Assistant sensors: last feed/diaper, minutes since feed/diaper, sleeping, minutes awake, and today's feeds, bottle volume, diapers and sleep. You can turn them off in the add-on configuration.
- Medicine is now on the home screen. The summary shows tummy time and longest sleep.

## 1.0.0
- First release.
