import CloudKit
import Foundation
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
            own = makeEngine(container.privateCloudDatabase, shared: false)
            theirs = makeEngine(container.sharedCloudDatabase, shared: true)
        }
        lock.unlock()
        push()
        Task {
            if (try? await container.accountStatus()) != .available {
                setStatus("Sign in to iCloud in the Settings app to back up and sync")
                return
            }
            if running { await fetch() }
            updateStatus()
        }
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
        return (saved, container)
    }

    /// Someone's invitation was opened on this phone.
    func accept(_ invitation: CKShare.Metadata) async throws {
        guard let container, invitation.participantRole != .owner else { return }
        _ = try await container.accept(invitation)
        let zone = invitation.share.recordID.zoneID
        try store.setShared(zone.zoneName, owner: zone.ownerName, writable: invitation.participantPermission == .readWrite)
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
                        let permission = (r as? CKShare)?.currentUserParticipant?.permission
                        try store.setShared(r.recordID.zoneID.zoneName, owner: r.recordID.zoneID.ownerName,
                                            writable: permission.map { $0 == .readWrite })
                    }
                } else {
                    // a child now shared with this person is read from the owner's zone only
                    let elsewhere = store.sharedZones()
                    records.removeAll { elsewhere[$0.recordID.zoneID.zoneName] != nil }
                    deletions.removeAll { elsewhere[$0.zoneID.zoneName] != nil }
                }
                try store.apply(records, deletions: deletions)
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
