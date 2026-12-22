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
    private var engine: CKSyncEngine?
    private var failure: String?

    private var stateURL: URL { LocalStore.fileURL.deletingLastPathComponent().appendingPathComponent("sync-state.json") }

    private var container: CKContainer? {
        (Bundle.main.object(forInfoDictionaryKey: "BTCloudContainer") as? String).map { CKContainer(identifier: $0) }
    }

    /// Starts syncing (once), or sends and fetches what is new.
    func start() {
        guard AppMode.isLocal, let container else { return }
        lock.lock()
        let running = engine != nil
        if !running {
            let saved = (try? Data(contentsOf: stateURL))
                .flatMap { try? JSONDecoder().decode(CKSyncEngine.State.Serialization.self, from: $0) }
            engine = CKSyncEngine(CKSyncEngine.Configuration(
                database: container.privateCloudDatabase, stateSerialization: saved, delegate: self))
        }
        let engine = self.engine!
        lock.unlock()
        push()
        Task {
            if (try? await container.accountStatus()) != .available {
                setStatus("Sign in to iCloud in the Settings app to back up and sync")
                return
            }
            if running { try? await engine.fetchChanges() }
            updateStatus()
        }
    }

    /// Hands the engine everything waiting to be uploaded.
    func push() {
        lock.lock(); let engine = self.engine; lock.unlock()
        guard let engine, let p = try? store.pending() else { return }
        var database: [CKSyncEngine.PendingDatabaseChange] = p.zones.map { .saveZone(CKRecordZone(zoneID: $0)) }
        database += p.deletedZones.map { .deleteZone($0) }
        engine.state.add(pendingDatabaseChanges: database)
        engine.state.add(pendingRecordZoneChanges: p.saves.map { .saveRecord($0) } + p.deletes.map { .deleteRecord($0) })
        updateStatus()
        if !database.isEmpty || !p.saves.isEmpty || !p.deletes.isEmpty { sendSoon(engine) }
    }

    /// Left alone, the engine uploads when iOS thinks it's a good moment, which
    /// can be many minutes. Ask for it a couple of seconds after a change.
    private var sending: Task<Void, Never>?
    private func sendSoon(_ engine: CKSyncEngine) {
        lock.lock(); defer { lock.unlock() }
        sending?.cancel()
        // detached: sendChanges must not be called from inside the engine's own callbacks
        sending = Task.detached { [weak self] in
            try? await Task.sleep(nanoseconds: 2_000_000_000)
            if Task.isCancelled { return }
            do {
                try await engine.sendChanges()
            } catch let error as CKError where error.code != .partialFailure && error.code != .operationCancelled {
                self?.failure = error.localizedDescription
            } catch {
                // single records that failed are reported to handleEvent
            }
            self?.updateStatus()
        }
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
        do {
            switch event {
            case .stateUpdate(let e):
                try JSONEncoder().encode(e.stateSerialization).write(to: stateURL, options: .atomic)

            case .accountChange(let e):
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
                @unknown default:
                    break
                }

            case .fetchedDatabaseChanges(let e):
                for d in e.deletions { try store.applyZoneDeletion(d.zoneID.zoneName) }
                if !e.deletions.isEmpty { applied() }

            case .fetchedRecordZoneChanges(let e):
                try store.apply(e.modifications.map(\.record), deletions: e.deletions.map(\.recordID))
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
