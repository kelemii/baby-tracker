import CloudKit
import Foundation
import UserNotifications
import WidgetKit

/// Keeps the on-phone database and the private iCloud database the same, using
/// Apple's sync engine (it handles retries, batching and push notifications).
/// Not part of the widget.
///
/// The list of changes waiting to be uploaded lives in the database
/// (sync_outbox), not in the engine: `push` hands the engine that list again
/// whenever something changes, so nothing is lost if the engine forgets.
final class CloudSync: CKSyncEngineDelegate, @unchecked Sendable {
    static let shared = CloudSync()
    /// Posted on the main thread when changes from iCloud were applied.
    static let changed = Notification.Name("napletCloudChanged")

    private let store = SyncStore(db: .shared)
    private let lock = NSLock()
    private let work = DispatchQueue(label: "naplet.sync")
    // everything below is read and written with `lock` held
    /// This person's own children, and those shared with them.
    private var own: CKSyncEngine?
    private var theirs: CKSyncEngine?
    private var failure: String?
    /// Own zones known to exist in iCloud, so they aren't created again with every upload.
    private var madeZones = Set<String>()
    private var sending: Task<Void, Never>?
    private var reverting = false
    /// Shared zones whose "view only" was checked against the invitation in this run.
    private var rechecked = Set<String>()
    /// Set while nobody is signed in to iCloud: nothing can be uploaded, and
    /// Settings says that instead of counting what is waiting.
    private var signedOut: String?

    private func locked<T>(_ body: () -> T) -> T {
        lock.lock(); defer { lock.unlock() }
        return body()
    }

    private func stateURL(shared: Bool) -> URL {
        LocalStore.fileURL.deletingLastPathComponent().appendingPathComponent(shared ? "sync-state-shared.json" : "sync-state.json")
    }

    /// nil while iCloud is switched off in Settings: everything that talks to iCloud asks here first.
    var container: CKContainer? {
        guard AppMode.cloudOn else { return nil }
        return (Bundle.main.object(forInfoDictionaryKey: "BTCloudContainer") as? String).map { CKContainer(identifier: $0) }
    }

    private func engines() -> [CKSyncEngine] {
        locked { [own, theirs].compactMap { $0 } }
    }

    private func makeEngine(_ database: CKDatabase, shared: Bool) -> CKSyncEngine {
        let saved = (try? Data(contentsOf: stateURL(shared: shared)))
            .flatMap { try? JSONDecoder().decode(CKSyncEngine.State.Serialization.self, from: $0) }
        return CKSyncEngine(CKSyncEngine.Configuration(database: database, stateSerialization: saved, delegate: self))
    }

    /// Starts syncing (once), or sends and fetches what is new.
    func start() {
        guard AppMode.isLocal else { return }
        guard AppMode.cloudOn else {
            updateStatus()
            // What was deleted over 30 days ago goes for good, if none of this log was ever in
            // iCloud. Otherwise that waits: see purge().
            work.async { if self.store.neverSynced { self.purge() } }
            return
        }
        guard let container else { return }
        lock.lock()
        let running = own != nil
        if !running {
            moveIfNeeded()
            if AppMode.syncRefetch {
                // something from iCloud couldn't be stored last time: ask for everything again
                try? FileManager.default.removeItem(at: stateURL(shared: false))
                try? FileManager.default.removeItem(at: stateURL(shared: true))
                AppMode.syncRefetch = false
            }
            own = makeEngine(container.privateCloudDatabase, shared: false)
            theirs = makeEngine(container.sharedCloudDatabase, shared: true)
        }
        lock.unlock()
        push()
        if !running, Self.environment == "development", AppMode.schemaSeed != Self.schemaSeed {
            Task { await seedSchema(container) }
        }
        Task {
            let status = try? await container.accountStatus()
            guard AppMode.cloudOn else { return } // switched off meanwhile
            guard status == .available else {
                locked { signedOut = "Sign in to iCloud in the Settings app to back up and sync" }
                updateStatus()
                // with nothing of this phone's in iCloud there is nothing to be behind on
                if status == .noAccount, store.neverSynced { purge() }
                return
            }
            locked { signedOut = nil }
            await identify()
            if await fetch(), !AppMode.syncRefetch {
                AppMode.cloudCatchUp = false
                purge()
            }
            updateStatus()
        }
    }

    /// The switch in Settings. Off: the engines go, and what is logged from then on waits in
    /// the list of changes (sync_outbox), as it does without a connection. The bookkeeping stays
    /// too, so switched on again the phone asks for what is new since, sends what waited, and
    /// two versions of an entry are merged. Nothing in iCloud is changed or removed.
    func setOn(_ on: Bool) async {
        guard on != AppMode.cloudOn else { return }
        if !on { AppMode.cloudCatchUp = true }
        AppMode.cloudOn = on
        if on {
            setStatus("Catching up with iCloud…")
            return start()
        }
        let old: [CKSyncEngine] = locked {
            let old = [own, theirs].compactMap { $0 }
            own = nil; theirs = nil
            sending?.cancel(); sending = nil
            failure = nil; signedOut = nil
            madeZones.removeAll(); rechecked.removeAll()
            return old
        }
        updateStatus()
        for engine in old { await engine.cancelOperations() }
    }

    /// Raised whenever a record gains a field (ok-2: an entry's "deleted at"),
    /// so that a build installed from a Mac teaches development iCloud the new
    /// field. The schema then has to be deployed to production in CloudKit
    /// Console before a build that uses it is uploaded.
    static let schemaSeed = "ok-2"

    static var environment: String {
        #if targetEnvironment(simulator)
        return "development"
        #else
        // only builds installed from a Mac carry a provisioning profile
        return Bundle.main.url(forResource: "embedded", withExtension: "mobileprovision") == nil ? "production" : "development"
        #endif
    }

    /// A TestFlight build after a Mac-installed one (or the other way round)
    /// talks to a different iCloud: start over there with what's on the phone.
    private func moveIfNeeded() {
        let syncedBefore = FileManager.default.fileExists(atPath: stateURL(shared: false).path)
        let before = AppMode.cloudEnvironment ?? (syncedBefore ? "development" : Self.environment)
        if before != Self.environment {
            do { try store.moveToNewServer() } catch { return } // tried again next launch
            try? FileManager.default.removeItem(at: stateURL(shared: false))
            try? FileManager.default.removeItem(at: stateURL(shared: true))
            AppMode.userID = ""
            AppMode.syncedAt = nil
        }
        AppMode.cloudEnvironment = Self.environment
    }

    private func seedSchema(_ container: CKContainer) async {
        let database = container.privateCloudDatabase
        let zone = CKRecordZone(zoneName: "schema")
        do {
            _ = try await database.modifyRecordZones(saving: [zone], deleting: [])
            let share = CKShare(recordZoneID: zone.zoneID)
            share["addOnly"] = ["x"]
            let result = try await database.modifyRecords(
                saving: SyncStore.sampleRecords(zone: zone.zoneID) + [share], deleting: [])
            for saved in result.saveResults.values { _ = try saved.get() }
            _ = try await database.modifyRecordZones(saving: [], deleting: [zone.zoneID])
            AppMode.schemaSeed = Self.schemaSeed
        } catch {
            AppMode.schemaSeed = "failed: \(error.localizedDescription)"
        }
    }

    /// Learns who is signed in to iCloud. True if it is someone else than
    /// before: then nothing of the previous person's is uploaded by itself.
    @discardableResult
    private func identify() async -> Bool {
        guard let id = try? await container?.userRecordID(), AppMode.cloudOn else { return false }
        let before = AppMode.userID
        AppMode.userID = id.recordName
        guard !before.isEmpty, before != id.recordName else { return false }
        try? store.otherAccount()
        locked { madeZones.removeAll() }
        applied()
        return true
    }

    /// Whether the owner limited this person to adding (kept on the invitation,
    /// which only the owner can change).
    static func isAddOnly(_ share: CKShare) -> Bool {
        let limited = share["addOnly"] as? [String] ?? []
        // while iCloud hasn't said who this is, give no more than the owner gave anyone they limited
        return AppMode.userID.isEmpty ? !limited.isEmpty : limited.contains(AppMode.userID)
    }

    private func shareRecord(babyID: Int64) async throws -> CKShare? {
        guard let container else { throw CKError(.badContainer) }
        let id = CKRecord.ID(recordName: CKRecordNameZoneWideShare, zoneID: SyncStore.zoneID("baby-\(babyID)"))
        do {
            return try await container.privateCloudDatabase.record(for: id) as? CKShare
        } catch let error as CKError where error.code == .unknownItem || error.code == .zoneNotFound {
            return nil
        }
    }

    enum Role: String, CaseIterable { case full, add, view }

    struct Person: Identifiable {
        let id: String
        let name: String
        let joined: Bool
        var role: Role
    }

    /// The people a child is shared with (for the owner).
    func people(babyID: Int64) async throws -> [Person] {
        guard let share = try await shareRecord(babyID: babyID) else { return [] }
        let addOnly = Set(share["addOnly"] as? [String] ?? [])
        return share.participants.enumerated().compactMap { index, p in
            guard p.role != .owner else { return nil }
            let who = p.userIdentity
            var name = who.nameComponents.map { PersonNameComponentsFormatter().string(from: $0) } ?? ""
            if name.isEmpty { name = who.lookupInfo?.emailAddress ?? who.lookupInfo?.phoneNumber ?? "Invited person" }
            let user = who.userRecordID?.recordName
            let role: Role = p.permission == .readOnly ? .view : user.map(addOnly.contains) == true ? .add : .full
            return Person(id: user ?? "invited-\(index)", name: name,
                          joined: user != nil && p.acceptanceStatus == .accepted, role: role)
        }
    }

    func setRole(_ role: Role, for person: String, babyID: Int64) async throws {
        guard let container, let share = try await shareRecord(babyID: babyID),
              let p = share.participants.first(where: { $0.userIdentity.userRecordID?.recordName == person }) else {
            throw CKError(.unknownItem)
        }
        var addOnly = Set(share["addOnly"] as? [String] ?? [])
        if role == .add { addOnly.insert(person) } else { addOnly.remove(person) }
        share["addOnly"] = addOnly.sorted()
        p.permission = role == .view ? .readOnly : .readWrite
        let result = try await container.privateCloudDatabase.modifyRecords(saving: [share], deleting: [])
        _ = try result.saveResults[share.recordID]?.get()
    }

    /// A notification for what someone else logged, then the reminders are
    /// re-timed, since they follow what everyone logs.
    private func tell(_ news: [SyncStore.News]) async {
        if !news.isEmpty, Reminders.isOn(.others), await Reminders.permission() == "granted" {
            let items = news.count > 3
                ? [SyncStore.News(child: news[0].child, text: "\(news.count) new things were logged")] : news
            for item in items {
                let content = UNMutableNotificationContent()
                content.title = item.child
                content.body = item.text
                content.sound = .default
                content.threadIdentifier = "baby-tracker"
                try? await UNUserNotificationCenter.current().add(
                    UNNotificationRequest(identifier: "other.\(UUID().uuidString)", content: content, trigger: nil))
            }
        }
        await Reminders.refresh()
    }

    /// Takes the name from the iCloud invitation until the person types their own.
    private func learnName(_ share: CKShare?) {
        guard AppMode.userName.isEmpty,
              let name = share?.currentUserParticipant?.userIdentity.nameComponents?.givenName else { return }
        AppMode.userName = name
    }

    /// Asks iCloud for what is new. True if it answered for every database.
    @discardableResult
    func fetch() async -> Bool {
        let all = engines()
        var ok = !all.isEmpty
        for engine in all {
            do { try await engine.fetchChanges() } catch { ok = false }
        }
        if ok, !AppMode.syncRefetch { AppMode.syncedAt = Date() }
        return ok
    }

    /// Removes for good the children that were deleted more than 30 days ago.
    /// Doing so removes them from iCloud and from every phone, so it is only
    /// done when this phone has just heard from iCloud: a phone that was
    /// switched off for a month can't know the child was brought back since.
    private func purge() {
        guard (try? LocalAPI.purgeDeleted()) == true else { return }
        applied()
        push()
    }

    /// Hands the engines everything waiting to be uploaded. Returns at once;
    /// the list is read off the main thread.
    func push() {
        work.async { self.pushNow(sendAfter: true) }
    }

    private func pushNow(sendAfter: Bool) {
        var any = false
        for engine in engines() {
            let shared = engine.database.databaseScope == .shared
            guard let p = try? store.pending(shared: shared) else { continue }
            let known = locked { madeZones }
            var database: [CKSyncEngine.PendingDatabaseChange] = p.zones
                .filter { !known.contains($0.zoneName) }.map { .saveZone(CKRecordZone(zoneID: $0)) }
            database += p.deletedZones.map { .deleteZone($0) }
            locked { for zone in p.deletedZones { madeZones.remove(zone.zoneName) } }
            engine.state.add(pendingDatabaseChanges: database)
            engine.state.add(pendingRecordZoneChanges: p.saves.map { .saveRecord($0) } + p.deletes.map { .deleteRecord($0) })
            any = any || !database.isEmpty || !p.saves.isEmpty || !p.deletes.isEmpty
            if !p.refused.isEmpty {
                let zones = p.refused
                Task.detached { await self.revert(zones) }
            }
        }
        updateStatus()
        if any, sendAfter { sendSoon() }
    }

    /// Left alone, the engine uploads when iOS thinks it's a good moment, which
    /// can be many minutes. Ask for it a couple of seconds after a change.
    private func sendSoon() {
        lock.lock(); defer { lock.unlock() }
        sending?.cancel()
        // detached: sendChanges must not be called from inside the engine's own callbacks
        sending = Task.detached { [weak self] in
            try? await Task.sleep(nanoseconds: 2_000_000_000)
            if Task.isCancelled { return }
            await self?.send()
        }
    }

    private func send() async {
        for engine in engines() {
            do {
                try await engine.sendChanges()
            } catch let error as CKError where error.code != .partialFailure && error.code != .operationCancelled {
                locked { failure = Self.describe(error) }
            } catch {
                // single records that failed are reported to handleEvent
            }
        }
        updateStatus()
    }

    /// Uploads what is waiting right now, without the usual short wait: the
    /// app is going to the background and may not get another chance soon.
    func flush() async {
        guard !engines().isEmpty else { return }
        locked { sending?.cancel(); sending = nil }
        await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
            work.async { self.pushNow(sendAfter: false); done.resume() }
        }
        await send()
    }

    private static func describe(_ error: CKError) -> String {
        error.code == .quotaExceeded ? "your iCloud storage is full" : error.localizedDescription
    }

    // MARK: sharing a child

    struct Problem: LocalizedError {
        let errorDescription: String?
    }

    /// The invitation for one child's zone, made the first time it's shared.
    func share(babyID: Int64, name: String) async throws -> (CKShare, CKContainer) {
        guard let container else { throw CKError(.badContainer) }
        start()
        await flush() // so the other person finds the log there
        let database = container.privateCloudDatabase
        let zone = CKRecordZone(zoneID: SyncStore.zoneID("baby-\(babyID)"))
        _ = try await database.modifyRecordZones(saving: [zone], deleting: [])
        let id = CKRecord.ID(recordName: CKRecordNameZoneWideShare, zoneID: zone.zoneID)
        if let existing = try? await database.record(for: id) as? CKShare { return (existing, container) }
        let share = CKShare(recordZoneID: zone.zoneID)
        share[CKShare.SystemFieldKey.title] = "\(name)'s log"
        share.publicPermission = .none
        let result = try await database.modifyRecords(saving: [share], deleting: [])
        guard let saved = try result.saveResults[share.recordID]?.get() as? CKShare else { throw CKError(.internalError) }
        learnName(saved)
        return (saved, container)
    }

    /// Someone's invitation was opened on this phone.
    func accept(_ invitation: CKShare.Metadata) async throws {
        guard AppMode.cloudOn else {
            throw Problem(errorDescription: "iCloud is off in Naplet, and a shared log comes through iCloud. Turn it on in Settings, under Data and backups, and open the invitation again.")
        }
        guard let container, invitation.participantRole != .owner else { return }
        // joining someone's log changes what is on this phone: keep a copy of how it was
        let hasLog = !((try? LocalStore.shared.query("SELECT 1 FROM babies LIMIT 1")) ?? []).isEmpty
        if hasLog { _ = try? Backup.make("before-join") }
        _ = try await container.accept(invitation)
        await identify()
        learnName(invitation.share)
        let zone = invitation.share.recordID.zoneID
        guard try store.setShared(zone.zoneName, owner: zone.ownerName, writable: invitation.participantPermission == .readWrite,
                                  addOnly: Self.isAddOnly(invitation.share)) else {
            throw Problem(errorDescription: "Someone else already shares this child with you. Ask them to stop sharing first.")
        }
        AppMode.isLocal = true
        start()
        await fetch()
        applied()
    }

    // MARK: changes iCloud will not take

    /// Changes are waiting for a child this person may only view. They can
    /// never be uploaded, and left alone this phone would show things nobody
    /// else sees. So, once the invitation confirms it is view only, they are
    /// undone: the owner's version comes back, and what was added here goes.
    private func revert(_ zones: [CKRecordZone.ID]) async {
        guard let database = container?.sharedCloudDatabase else { return }
        let free: Bool = locked {
            if reverting { return false }
            reverting = true
            return true
        }
        guard free else { return } // one at a time
        defer { locked { reverting = false } }
        var undone = 0, child = "this child"
        for zone in zones {
            let shareID = CKRecord.ID(recordName: CKRecordNameZoneWideShare, zoneID: zone)
            // can't ask right now: they stay waiting, and this is tried again
            guard let share = try? await database.record(for: shareID) as? CKShare else { continue }
            if share.currentUserParticipant?.permission == .readWrite {
                // allowed after all. Once per run, so a server that keeps refusing can't make this go round forever.
                guard locked({ rechecked.insert(zone.zoneName).inserted }) else { continue }
                _ = try? store.setShared(zone.zoneName, owner: zone.ownerName, writable: true, addOnly: Self.isAddOnly(share))
                push()
                continue
            }
            let ids = store.changes(in: zone)
            for start in stride(from: 0, to: ids.count, by: 200) {
                let some = Array(ids[start..<min(start + 200, ids.count)])
                guard let found = try? await database.records(for: some) else { break }
                for id in some {
                    switch found[id] {
                    case .success(let record)?:
                        if (try? store.revert(id, to: record)) != nil { undone += 1 }
                    case .failure(let error as CKError)? where error.code == .unknownItem:
                        if (try? store.revert(id, to: nil)) != nil { undone += 1 }
                    default:
                        break // tried again later
                    }
                }
            }
            if let id = Int64(zone.zoneName.dropFirst(5)),
               let name = (try? store.db.one("SELECT name FROM babies WHERE id = ?", [id]))?["name"] as? String { child = name }
        }
        guard undone > 0 else { return }
        AppMode.notice = "You can only view \(child)'s log now, so \(undone) change\(undone == 1 ? "" : "s") you made on this iPhone \(undone == 1 ? "was" : "were") undone."
        applied()
        updateStatus()
    }

    // MARK: status shown in Settings

    private func updateStatus() {
        guard AppMode.cloudOn else { return setStatus(Self.offStatus) }
        let waiting = store.waiting
        if let signedOut = locked({ signedOut }) {
            setStatus(signedOut)
        } else if let failure = locked({ failure }) {
            setStatus("iCloud problem: \(failure)")
        } else if waiting > 0 {
            setStatus("Waiting to upload \(waiting) change\(waiting == 1 ? "" : "s") to iCloud")
        } else {
            setStatus("Backed up to iCloud at \(Date().formatted(date: .omitted, time: .shortened))")
        }
    }

    static let offStatus = "iCloud is off. The log is only on this iPhone"

    private func setStatus(_ text: String) {
        guard text != AppMode.syncStatus else { return }
        AppMode.syncStatus = text
        // so Settings shows it without being reopened
        DispatchQueue.main.async { NotificationCenter.default.post(name: Self.changed, object: nil) }
    }

    private func applied() {
        WidgetCenter.shared.reloadAllTimelines()
        // what another phone logged goes on to this person's own server too
        ServerMirror.shared.kick()
        DispatchQueue.main.async { NotificationCenter.default.post(name: Self.changed, object: nil) }
    }

    // MARK: engine

    /// Stores what iCloud sent. The engine won't send it again, so if the
    /// database is busy this waits and retries before giving up.
    private func keep(_ records: [CKRecord], _ deletions: [CKRecord.ID]) async throws {
        var wait: UInt64 = 300_000_000
        for attempt in 1...4 {
            do {
                try store.apply(records, deletions: deletions)
                return
            } catch {
                if attempt == 4 { throw error }
                try? await Task.sleep(nanoseconds: wait)
                wait *= 3
            }
        }
    }

    func handleEvent(_ event: CKSyncEngine.Event, syncEngine: CKSyncEngine) async {
        // An engine that was switched off may still have something to say. None of it counts, its
        // place in iCloud's list of changes included: that part is asked for again later.
        guard engines().contains(where: { $0 === syncEngine }) else { return }
        let shared = syncEngine.database.databaseScope == .shared
        var fetched = false // the event carries data from iCloud that it will not send again
        do {
            switch event {
            case .stateUpdate(let e):
                try JSONEncoder().encode(e.stateSerialization).write(to: stateURL(shared: shared), options: .atomic)

            case .accountChange(let e):
                if shared { break } // handled once, by the engine for own children
                locked { madeZones.removeAll(); rechecked.removeAll() }
                switch e.changeType {
                case .signIn:
                    // also sent the first time the engine runs on this phone
                    locked { signedOut = nil }
                    if await identify() { break } // another person: their iCloud doesn't get this log by itself
                    try SyncSchema.markAll(in: store.db)
                    push()
                case .signOut:
                    // what is known about the server is kept: the same person usually signs in again
                    locked { signedOut = "Signed out of iCloud. Your log is still on this iPhone." }
                    updateStatus()
                case .switchAccounts:
                    try store.otherAccount()
                    AppMode.userID = ""
                    AppMode.syncedAt = nil
                    applied()
                @unknown default:
                    break
                }

            case .fetchedDatabaseChanges(let e):
                fetched = true
                var reupload = false
                if shared {
                    for m in e.modifications { try store.setShared(m.zoneID.zoneName, owner: m.zoneID.ownerName) }
                } else {
                    locked { for m in e.modifications { madeZones.insert(m.zoneID.zoneName) } }
                }
                let theirs = store.sharedZones()
                for d in e.deletions {
                    let zone = d.zoneID.zoneName
                    locked { _ = madeZones.remove(zone) }
                    if shared {
                        // a removed zone means access was taken away (by the person who shared it, not a namesake)
                        if theirs[zone]?.owner == d.zoneID.ownerName { try store.applyZoneDeletion(zone) }
                    } else if theirs[zone] != nil {
                        continue // that child is read from its owner's zone
                    } else if d.reason == .encryptedDataReset || AppMode.cloudCatchUp {
                        // iCloud lost the data, the phone didn't: the log is uploaded again, never deleted.
                        // The same if it was removed while iCloud was switched off here: the log on this
                        // phone went on by itself and may be the only one left.
                        try store.reupload(zone: zone)
                        reupload = true
                    } else {
                        try store.applyZoneDeletion(zone)
                    }
                }
                if !e.deletions.isEmpty { applied() }
                if reupload { push() }

            case .fetchedRecordZoneChanges(let e):
                fetched = true
                var records = e.modifications.map(\.record), deletions = e.deletions.map(\.recordID)
                if shared {
                    // each zone once, and the invitation itself says what this person may do
                    var mine = Set<CKRecordZone.ID>()
                    for zone in Set(records.map(\.recordID.zoneID) + deletions.map(\.zoneID)) {
                        if try store.setShared(zone.zoneName, owner: zone.ownerName) { mine.insert(zone) }
                    }
                    for share in records.compactMap({ $0 as? CKShare }) where mine.contains(share.recordID.zoneID) {
                        learnName(share)
                        let zone = share.recordID.zoneID
                        try store.setShared(zone.zoneName, owner: zone.ownerName,
                                            writable: share.currentUserParticipant.map { $0.permission == .readWrite },
                                            addOnly: Self.isAddOnly(share))
                        locked { _ = rechecked.remove(zone.zoneName) }
                    }
                    records.removeAll { !mine.contains($0.recordID.zoneID) }
                    deletions.removeAll { !mine.contains($0.zoneID) }
                } else {
                    // a child now shared with this person is read from the owner's zone only
                    let elsewhere = store.sharedZones()
                    records.removeAll { elsewhere[$0.recordID.zoneID.zoneName] != nil }
                    deletions.removeAll { elsewhere[$0.zoneID.zoneName] != nil }
                }
                let news = store.news(in: records)
                try await keep(records, deletions)
                await tell(news)
                if !e.modifications.isEmpty || !e.deletions.isEmpty { applied() }
                if shared { push() } // a role that changed may free, or refuse, what is waiting

            case .sentDatabaseChanges(let e):
                for id in e.deletedZoneIDs { try store.deletedZone(id.zoneName) }
                locked {
                    for zone in e.savedZones { madeZones.insert(zone.zoneID.zoneName) }
                    for f in e.failedZoneSaves { failure = Self.describe(f.error) }
                }

            case .sentRecordZoneChanges(let e):
                try store.saved(e.savedRecords)
                try store.deleted(e.deletedRecordIDs)
                locked { failure = nil }
                for f in e.failedRecordSaves { try handle(f.record.recordID, f.error, syncEngine) }
                for (id, error) in e.failedRecordDeletes { try handle(id, error, syncEngine, deleting: true) }
                updateStatus()

            case .didFetchChanges, .didSendChanges:
                updateStatus()

            default:
                break
            }
        } catch {
            if fetched {
                // the engine believes this phone has it now: fetch everything again at the next launch
                AppMode.syncRefetch = true
                locked { failure = "some changes couldn't be saved on this iPhone. Close Naplet and open it again." }
            } else {
                locked { failure = "couldn't save on this iPhone" }
            }
            updateStatus()
        }
    }

    /// One record that iCloud did not take.
    private func handle(_ id: CKRecord.ID, _ error: CKError, _ engine: CKSyncEngine, deleting: Bool = false) throws {
        let zone = id.zoneID.zoneName
        let again: CKSyncEngine.PendingRecordZoneChange = deleting ? .deleteRecord(id) : .saveRecord(id)
        switch error.code {
        case .serverRecordChanged:
            // changed on another phone too: merged, or the later change wins
            if let server = error.serverRecord {
                try store.apply([server], deletions: [])
                applied()
                push()
            }
        case .permissionFailure where engine.database.databaseScope == .shared:
            // view only: what is waiting is undone once the invitation confirms it (see revert)
            try store.setShared(zone, owner: id.zoneID.ownerName, writable: false)
            engine.state.remove(pendingRecordZoneChanges: [again])
            push()
        case .zoneNotFound where engine.database.databaseScope == .shared:
            try store.applyZoneDeletion(zone)
            applied()
        case .zoneNotFound:
            locked { _ = madeZones.remove(zone) }
            if deleting {
                try store.deleted([id]) // gone along with its zone
            } else {
                store.forget(id)
                engine.state.add(pendingDatabaseChanges: [.saveZone(CKRecordZone(zoneID: id.zoneID))])
                engine.state.add(pendingRecordZoneChanges: [again])
            }
        case .unknownItem:
            if deleting {
                try store.deleted([id]) // already gone
            } else {
                store.forget(id)
                engine.state.add(pendingRecordZoneChanges: [again])
            }
        case .networkFailure, .networkUnavailable, .zoneBusy, .serviceUnavailable, .notAuthenticated,
             .requestRateLimited, .operationCancelled, .batchRequestFailed:
            break // the engine tries these again itself, and push() hands them over again
        default:
            locked { failure = Self.describe(error) }
        }
    }

    func nextRecordZoneChangeBatch(_ context: CKSyncEngine.SendChangesContext,
                                   syncEngine: CKSyncEngine) async -> CKSyncEngine.RecordZoneChangeBatch? {
        guard engines().contains(where: { $0 === syncEngine }) else { return nil }
        let pending = syncEngine.state.pendingRecordZoneChanges.filter { context.options.scope.contains($0) }
        let store = self.store
        return await CKSyncEngine.RecordZoneChangeBatch(pendingChanges: pending) { id in
            if let record = store.record(for: id) { return record }
            syncEngine.state.remove(pendingRecordZoneChanges: [.saveRecord(id)])
            return nil
        }
    }
}
