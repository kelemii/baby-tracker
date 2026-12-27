import CloudKit
import SwiftUI
import UIKit
import UserNotifications

/// Apple's invite sheet for one child: who may see the log, and whether each
/// of them can change it or only view it.
@MainActor
final class Sharing: NSObject, UICloudSharingControllerDelegate {
    static let shared = Sharing()
    private var title = ""

    private static let off: [String: Any] = ["ok": false, "message": "Turn iCloud on first, in Settings under Data and backups"]

    func present(babyID: Int64) async -> [String: Any] {
        guard AppMode.cloudOn else { return Self.off }
        guard let row = try? LocalStore.shared.one("SELECT name FROM babies WHERE id = ?", [babyID]),
              let name = row["name"] as? String else { return ["ok": false, "message": "Choose a child first"] }
        let prefs = (try? LocalAPI.prefs()) ?? [:]
        if prefs["pet_time"] != nil || prefs["pet_name"] != nil {
            let pet = prefs["pet_name"] as? String ?? "the pet"
            guard let include = await askAboutPet(pet, child: name) else { return ["ok": true] }
            try? LocalAPI.setPetShared(include, babyID: babyID)
        }
        do {
            let (share, container) = try await CloudSync.shared.share(babyID: babyID, name: name)
            title = "\(name)'s log"
            let sheet = UICloudSharingController(share: share, container: container)
            sheet.availablePermissions = [.allowPrivate, .allowReadOnly, .allowReadWrite]
            sheet.delegate = self
            guard var top = Self.window?.rootViewController else { return ["ok": false, "message": "Couldn't open sharing"] }
            while let next = top.presentedViewController { top = next }
            sheet.popoverPresentationController?.sourceView = top.view
            top.present(sheet, animated: true)
            return ["ok": true]
        } catch {
            return ["ok": false, "message": "Couldn't share: \(error.localizedDescription)"]
        }
    }

    /// The list of people and what each may do.
    func presentPeople(babyID: Int64) -> [String: Any] {
        guard AppMode.cloudOn else { return Self.off }
        guard let row = try? LocalStore.shared.one("SELECT name FROM babies WHERE id = ?", [babyID]),
              let name = row["name"] as? String,
              var top = Self.window?.rootViewController else { return ["ok": false, "message": "Choose a child first"] }
        while let next = top.presentedViewController { top = next }
        top.present(UIHostingController(rootView: PeopleView(babyID: babyID, childName: name)), animated: true)
        return ["ok": true]
    }

    /// nil: cancelled.
    private func askAboutPet(_ pet: String, child: String) async -> Bool? {
        guard var top = Self.window?.rootViewController else { return nil }
        while let next = top.presentedViewController { top = next }
        return await withCheckedContinuation { done in
            let alert = UIAlertController(title: "Share the pet reminder too?",
                                          message: "The people you share \(child)'s log with would also see when to feed \(pet), and can mark \(pet) fed.",
                                          preferredStyle: .alert)
            alert.addAction(UIAlertAction(title: "Share pet reminder", style: .default) { _ in done.resume(returning: true) })
            alert.addAction(UIAlertAction(title: "Only \(child)'s log", style: .default) { _ in done.resume(returning: false) })
            alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in done.resume(returning: nil) })
            top.present(alert, animated: true)
        }
    }

    private static var window: UIWindow? {
        UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap(\.windows).first { $0.isKeyWindow }
    }

    func itemTitle(for csc: UICloudSharingController) -> String? { title }

    func cloudSharingController(_ csc: UICloudSharingController, failedToSaveShareWithError error: Error) {
        let alert = UIAlertController(title: "Couldn't share", message: error.localizedDescription, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "OK", style: .default))
        csc.present(alert, animated: true)
    }

    static func accept(_ invitation: CKShare.Metadata) {
        Task { @MainActor in
            do {
                try await CloudSync.shared.accept(invitation)
                NotificationCenter.default.post(name: .napletUseLocal, object: nil)
                // "What others log" is on from the start, and joining is what it is for
                if invitation.participantRole != .owner, Reminders.isOn(.others) {
                    await Reminders.requestPermission()
                    await Reminders.refresh()
                }
            } catch {
                let alert = UIAlertController(title: "Couldn't join", message: error.localizedDescription, preferredStyle: .alert)
                alert.addAction(UIAlertAction(title: "OK", style: .default))
                window?.rootViewController?.present(alert, animated: true)
            }
        }
    }
}

/// SwiftUI has no way of its own to receive an accepted invitation.
final class AppDelegate: NSObject, UIApplicationDelegate {
    func application(_ application: UIApplication,
                     didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        application.registerForRemoteNotifications() // silent pushes for other phones' changes
        return true
    }

    /// iCloud's silent push: something changed on another phone.
    func application(_ application: UIApplication,
                     didReceiveRemoteNotification userInfo: [AnyHashable: Any]) async -> UIBackgroundFetchResult {
        CloudSync.shared.start()
        await CloudSync.shared.fetch()
        await LiveTimers.refresh()
        return .newData
    }

    func application(_ application: UIApplication, configurationForConnecting session: UISceneSession,
                     options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        let configuration = UISceneConfiguration(name: nil, sessionRole: session.role)
        configuration.delegateClass = SceneDelegate.self
        return configuration
    }
}

final class SceneDelegate: NSObject, UIWindowSceneDelegate {
    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        if let invitation = options.cloudKitShareMetadata { Sharing.accept(invitation) }
    }

    func windowScene(_ windowScene: UIWindowScene, userDidAcceptCloudKitShareWith invitation: CKShare.Metadata) {
        Sharing.accept(invitation)
    }
}
