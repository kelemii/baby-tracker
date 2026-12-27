# Naplet privacy policy

**DRAFT, not in effect yet.** Before publishing: fill in the two places marked
[TO FILL IN], check that the text still matches the app, and remove this note.

Last updated: [TO FILL IN: date of publication]

Naplet is a baby tracker for iPhone. This policy covers the iPhone app and its
widget, and the optional Home Assistant add-on that you can run yourself.

## In short

* The developer does not receive your log, or anything else you enter. The
  developer runs no server for Naplet.
* There are no ads, no analytics, no tracking, and no Naplet account.
* Your log is kept on your iPhone and in iCloud. It goes to other people or
  other services only when you set that up.

## What Naplet stores

Naplet stores what you type or tap in:

* each child's name and date of birth;
* the entries you log: feeds, nursing, pumping, solid foods, diapers, sleep,
  growth, medicine, vaccines, milestones, temperature, notes and the rest;
* appointments, with the place and notes you add;
* your settings, such as units, saved foods, reminders and a pet's name and
  feeding times;
* the name you want others to see on entries you log. If you share a log, the
  app may fill in your first name from iCloud sharing, and you can change it.

It is used only to show you the log, its summaries, reminders, the widget and the
Live Activity. A running night sleep or nursing shows on the Lock Screen with the
child's name, where anyone who picks up the phone can see it. You can turn that off
in the app under Settings, Reminders, or turn Live Activities off for Naplet in the
iPhone's Settings.

## Where it is kept

**On your iPhone.** The log is a database in the app's own storage. The app also
keeps copies of it there: 7 daily and 5 weekly ones, and a few made before a
restore, before joining a shared log or when you ask. All of this can also be
part of your iPhone's own backup, if you use one, also when that backup is kept in iCloud.

**In your iCloud.** If your iPhone is signed in to iCloud, the log syncs through
your iCloud account using Apple's CloudKit. What you enter is stored in fields
that CloudKit encrypts. Technical details, such as record numbers and the time
of the last change, are not in those encrypted fields. You can switch this off in the
app, under Settings, Data and backups, or on the first screen before you add a
child. From then on Naplet on that iPhone sends
nothing to iCloud and fetches nothing from it. What is already in iCloud stays
there until you delete it, and people you shared with keep what they have. The developer cannot open
your private iCloud data. Apple's handling of iCloud data is covered by
[Apple's privacy policy](https://www.apple.com/legal/privacy/).

**On your own server, only if you connect one.** Some people run the Naplet
add-on on their own Home Assistant server. If you pair the app with it, the app
shows and changes the log kept there and keeps no copy of it on the phone, or, if you turn on "Keep my server up to date", sends
it a copy of the log on your phone. That includes entries that others share with
you. The connection is encrypted, and its sign-in token is kept in the iPhone's
Keychain. You, or whoever runs that server, control what is on it.

## Who else can see it

**People you invite.** You can share a child's log with others through iCloud and
choose whether they can change it, only add to it, or only view it. They see that
child's entries and appointments and the names of the people who logged them. The
app asks whether to include the pet reminder. You can stop sharing at any time.
Copies that someone exported, or sent to their own server, stay with them.

**Whoever you give a summary to.** The summary for the doctor is made on your iPhone
or in your browser, and goes only where you send or print it. Notes are left out
unless you include them.

**Apple, if you use Siri or Shortcuts.** The app gives iOS your children's names, so
that you can say them. What you say to Siri is handled by Apple under its privacy
policy. Siri requests are saved in your log like any other entry.

**Anthropic, only if you scan handwritten notes.** This is available only when the
app shows a log on your own server, and only after the person who runs the server
has added their own Anthropic key. The app asks for your agreement before the first
photo on each phone or browser, and you can take it back. When you take or choose a photo to scan, the
app sends it to your server, and the server sends it to Anthropic, whose AI model
reads it. The photo is sent with a list of foods your family has logged and
common shorthand, to help with reading it. Naplet does not keep the photo. Anthropic handles it under its
own terms and [privacy policy](https://www.anthropic.com/legal/privacy). If you
don't scan, nothing is sent to Anthropic.

**Home Assistant, if you use the add-on.** The add-on gives your own Home
Assistant sensor values such as the time of the last feed. What Home Assistant
does with them depends on how you set it up.

**Nobody else.** Naplet does not sell data or share it with advertisers or data
brokers. If you have allowed iPhone analytics to be shared with app developers,
Apple may give the developer crash reports and usage figures, under Apple's
policy. If you send feedback through TestFlight, Apple passes on what you send.

## Permissions the app asks for

* **Notifications**, for reminders. They are scheduled on the iPhone itself.
* **Camera**, only to photograph handwritten notes for scanning.
* **Local network**, only to reach your own server.

You can refuse any of these, or change your mind in the iPhone's Settings, and
use the rest of the app.

## How long it is kept, and deleting it

* The log is kept until you delete it.
* A deleted entry or child can be restored for 30 days and is then removed for
  good the next time the app of the log's owner (or your server) clears up.
  Copies kept on the iPhone can hold it for some weeks longer, until newer copies
  replace them.
* Deleting the app removes the log and its copies from that iPhone. It does
  **not** remove the log from iCloud. To do that, open the iPhone's Settings, tap
  your name, then iCloud, and delete Naplet's data in the list of apps that store
  data there. This also removes logs you shared from the people you shared with.
* Data on your own server is deleted on that server. Exported files and backups
  you made elsewhere are yours to delete.

Since the developer holds none of your data, the developer cannot look it up or
delete it for you.

## Children

Naplet is for parents and carers, not for children to use. The information about
a child is entered by you and stays where this policy describes.

## Changes and contact

If this policy changes, the new version is published on this page with a new date.

Questions: [TO FILL IN: contact address or support page]
