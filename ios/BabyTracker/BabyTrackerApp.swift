import SwiftUI

@main
struct BabyTrackerApp: App {
    @StateObject private var model = AppModel()

    var body: some Scene {
        WindowGroup {
            RootView()
                .environmentObject(model)
        }
    }
}

struct RootView: View {
    @EnvironmentObject var model: AppModel

    var body: some View {
        Group {
            if let config = model.config {
                TrackerScreen(config: config)
                    .id(config.token) // fresh web view after re-pairing
            } else {
                SetupView()
            }
        }
        // Tapping "Open in Baby Tracker app" in Home Assistant lands here.
        .onOpenURL { url in
            Task { await model.pair(with: url.absoluteString) }
        }
        .alert("Baby Tracker", isPresented: Binding(
            get: { model.alert != nil },
            set: { if !$0 { model.alert = nil } }
        )) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(model.alert ?? "")
        }
    }
}
