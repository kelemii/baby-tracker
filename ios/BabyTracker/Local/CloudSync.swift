import CloudKit
import Foundation
import UserNotifications
import WidgetKit

/// Keeps the on-phone database and the private iCloud database the same, using
/// Apple's sync engine (it handles retries, batching and push notifications).
/// Not part of the widget.
final class CloudSync: CKSyncEngineDelegate, @unchecked Sendable {
    static let shared = CloudSync()
    /// Posted on the main thread when changes from iCloud were applied.
    static let changed = Notification.Name("napletCloudChanged")

    private let store = SyncStore(db: .shared)
    private let lock = NSLock()
    /// This person's own children, and those shared with them.
    private var own: CKSyncEngine?
    private var theirs: CKSyncEngine?
    private var failure: String?

    private func stateURL(shared: Bool) -> URL {
        LocalStore.fileURL.deletingLastPathComponent().appendingPathComponent(shared ? "sync-state-shared.json" : "sync-state.json")
    }

    var container: CKContainer? {
        (Bundle.main.object(forInfoDictionaryKey: "BTCloudContainer") as? String).map { CKContainer(identifier: $0) }
    }

    private func engines() -> [CKSyncEngine] {
        lock.lock(); defer { lock.unlock() }
        return [own, theirs].compactMap { $0 }
    }

    private func makeEngine(_ database: CKDatabase, shared: Bool) -> CKSyncEngine {
        let saved = (try? Data(contentsOf: stateURL(shared: shared)))
            .flatMap { try? JSONDecoder().decode(CKSyncEngine.State.Serialization.self, from: $0) }
        return CKSyncEngine(CKSyncEngine.Configuration(database: database, stateSerialization: saved, delegate: self))
    }

    /// Starts syncing (once), or sends and fetches what is new.
    func start() {
        guard AppMode.isLocal, let container else { return }
        lock.lock()
        let running = own != nil
        if !running {
            moveIfNeeded()
            own = makeEngine(container.privateCloudDatabase, shared: false)
            theirs = makeEngine(container.sharedCloudDatabase, shared: true)
        }
        lock.unlock()
        push()
        if !running, Self.environment == "development", AppMode.schemaSeed != "ok-1" {
            Task { await seedSchema(container) }
        }
        Task {
            if (try? await container.accountStatus()) != .available {
                setStatus("Sign in to iCloud in the Settings app to back up and sync")
                return
            }
            await identify()
            if running { await fetch() }
            updateStatus()
        }
    }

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
            AppMode.schemaSeed = "ok-1"
        } catch {
            AppMode.schemaSeed = "failed: \(error.localizedDescription)"
        }
    }

    private func identify() async {
        if let id = try? await container?.userRecordID() { AppMode.userID = id.recordName }
    }

    /// Whether the owner limited this person to adding (kept on the invitation,
    /// which only the owner can change).
    static func isAddOnly(_ share: CKShare) -> Bool {
        (share["addOnly"] as? [String] ?? []).contains(AppMode.userID)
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
        if Reminders.isOn(.others), await Reminders.permission() == "granted" {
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

    func fetch() async {
        for engine in engines() { try? await engine.fetchChanges() }
    }

    /// Hands the engines everything waiting to be uploaded.
    func push() {
        var any = false
        for engine in engines() {
            let shared = engine.database.databaseScope == .shared
            guard let p = try? store.pending(shared: shared) else { continue }
            var database: [CKSyncEngine.PendingDatabaseChange] = p.zones.map { .saveZone(CKRecordZone(zoneID: $0)) }
            database += p.deletedZones.map { .deleteZone($0) }
            engine.state.add(pendingDatabaseChanges: database)
            engine.state.add(pendingRecordZoneChanges: p.saves.map { .saveRecord($0) } + p.deletes.map { .deleteRecord($0) })
            any = any || !database.isEmpty || !p.saves.isEmpty || !p.deletes.isEmpty
        }
        updateStatus()
        if any { sendSoon() }
    }

    /// Left alone, the engine uploads when iOS thinks it's a good moment, which
    /// can be many minutes. Ask for it a couple of seconds after a change.
    private var sending: Task<Void, Never>?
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
                failure = error.localizedDescription
            } catch {
                // single records that failed are reported to handleEvent
            }
        }
        updateStatus()
    }

    // MARK: sharing a child

    /// The invitation for one child's zone, made the first time it's shared.
    func share(babyID: Int64, name: String) async throws -> (CKShare, CKContainer) {
        guard let container else { throw CKError(.badContainer) }
        start()
        await send() // so the other person finds the log there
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
        guard let container, invitation.participantRole != .owner else { return }
        _ = try await container.accept(invitation)
        await identify()
        learnName(invitation.share)
        let zone = invitation.share.recordID.zoneID
        try store.setShared(zone.zoneName, owner: zone.ownerName, writable: invitation.participantPermission == .readWrite,
                            addOnly: Self.isAddOnly(invitation.share))
        AppMode.isLocal = true
        start()
        await fetch()
        applied()
    }

    // MARK: status shown in Settings

    private func updateStatus() {
        let waiting = store.waiting
        if let failure {
            setStatus("iCloud problem: \(failure)")
        } else if waiting > 0 {
            setStatus("Waiting to upload \(waiting) change\(waiting == 1 ? "" : "s") to iCloud")
        } else {
            setStatus("Backed up to iCloud at \(Date().formatted(date: .omitted, time: .shortened))")
        }
    }

    private func setStatus(_ text: String) {
        guard text != AppMode.syncStatus else { return }
        AppMode.syncStatus = text
        // so Settings shows it without being reopened
        DispatchQueue.main.async { NotificationCenter.default.post(name: Self.changed, object: nil) }
    }

    private func applied() {
        WidgetCenter.shared.reloadAllTimelines()
        DispatchQueue.main.async { NotificationCenter.default.post(name: Self.changed, object: nil) }
    }

    // MARK: engine

    func handleEvent(_ event: CKSyncEngine.Event, syncEngine: CKSyncEngine) async {
        let shared = syncEngine.database.databaseScope == .shared
        do {
            switch event {
            case .stateUpdate(let e):
                try JSONEncoder().encode(e.stateSerialization).write(to: stateURL(shared: shared), options: .atomic)

            case .accountChange(let e):
                if shared { break } // handled once, by the engine for own children
                switch e.changeType {
                case .signIn:
                    try SyncSchema.markAll(in: store.db)
                    push()
                case .signOut:
                    store.forgetServer()
                    setStatus("Signed out of iCloud. Your log is still on this iPhone.")
                case .switchAccounts:
                    // one family's log is never uploaded to another account by itself
                    store.forgetServer()
                    try store.db.run("DELETE FROM sync_outbox")
                    for zone in store.sharedZones().keys { try store.applyZoneDeletion(zone) }
                @unknown default:
                    break
                }

            case .fetchedDatabaseChanges(let e):
                if shared {
                    for m in e.modifications { try store.setShared(m.zoneID.zoneName, owner: m.zoneID.ownerName) }
                }
                // in the shared database a removed zone means access was taken away
                for d in e.deletions where shared || store.sharedZones()[d.zoneID.zoneName] == nil {
                    try store.applyZoneDeletion(d.zoneID.zoneName)
                }
                if !e.deletions.isEmpty { applied() }

            case .fetchedRecordZoneChanges(let e):
                var records = e.modifications.map(\.record), deletions = e.deletions.map(\.recordID)
                if shared {
                    for r in records {
                        // the invitation itself says what this person may do
                        let share = r as? CKShare
                        learnName(share)
                        try store.setShared(r.recordID.zoneID.zoneName, owner: r.recordID.zoneID.ownerName,
                                            writable: share?.currentUserParticipant.map { $0.permission == .readWrite },
                                            addOnly: share.map(Self.isAddOnly))
                    }
                } else {
                    // a child now shared with this person is read from the owner's zone only
                    let elsewhere = store.sharedZones()
                    records.removeAll { elsewhere[$0.recordID.zoneID.zoneName] != nil }
                    deletions.removeAll { elsewhere[$0.zoneID.zoneName] != nil }
                }
                let news = store.news(in: records)
                try store.apply(records, deletions: deletions)
                await tell(news)
                if !e.modifications.isEmpty || !e.deletions.isEmpty { applied() }

            case .sentDatabaseChanges(let e):
                for id in e.deletedZoneIDs { try store.deletedZone(id.zoneName) }
                for f in e.failedZoneSaves { failure = f.error.localizedDescription }

            case .sentRecordZoneChanges(let e):
                try store.saved(e.savedRecords)
                try store.deleted(e.deletedRecordIDs)
                failure = nil
                for f in e.failedRecordSaves { try handle(f, syncEngine) }
                updateStatus()

            case .didFetchChanges, .didSendChanges:
                updateStatus()

            default:
                break
            }
        } catch {
            failure = "couldn't save on this phone"
            updateStatus()
        }
    }

    private func handle(_ f: CKSyncEngine.Event.SentRecordZoneChanges.FailedRecordSave, _ engine: CKSyncEngine) throws {
        let id = f.record.recordID
        switch f.error.code {
        case .serverRecordChanged:
            // changed on another phone too: the later change wins
            if let server = f.error.serverRecord {
                try store.apply([server], deletions: [])
                applied()
                push()
            }
        case .permissionFailure:
            // view only: drop the change and put the owner's version back
            let zone = id.zoneID.zoneName
            try store.setShared(zone, owner: id.zoneID.ownerName, writable: false)
            try store.discardChanges(in: zone)
            engine.state.remove(pendingRecordZoneChanges: [.saveRecord(id)])
        case .zoneNotFound where engine.database.databaseScope == .shared:
            try store.applyZoneDeletion(id.zoneID.zoneName)
            applied()
        case .zoneNotFound:
            store.forget(id)
            engine.state.add(pendingDatabaseChanges: [.saveZone(CKRecordZone(zoneID: id.zoneID))])
            engine.state.add(pendingRecordZoneChanges: [.saveRecord(id)])
        case .unknownItem:
            store.forget(id)
            engine.state.add(pendingRecordZoneChanges: [.saveRecord(id)])
        case .networkFailure, .networkUnavailable, .zoneBusy, .serviceUnavailable, .notAuthenticated,
             .requestRateLimited, .operationCancelled, .batchRequestFailed:
            break // the engine tries these again itself
        default:
            failure = f.error.localizedDescription
        }
    }

    func nextRecordZoneChangeBatch(_ context: CKSyncEngine.SendChangesContext,
                                   syncEngine: CKSyncEngine) async -> CKSyncEngine.RecordZoneChangeBatch? {
        let pending = syncEngine.state.pendingRecordZoneChanges.filter { context.options.scope.contains($0) }
        let store = self.store
        return await CKSyncEngine.RecordZoneChangeBatch(pendingChanges: pending) { id in
            if let record = store.record(for: id) { return record }
            syncEngine.state.remove(pendingRecordZoneChanges: [.saveRecord(id)])
            return nil
        }
    }
}
