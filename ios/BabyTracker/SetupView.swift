import SwiftUI

struct SetupView: View {
    @EnvironmentObject var model: AppModel
    @State private var manual = ""
    @State private var showManual = false

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 22) {
                Image("Logo")
                    .resizable()
                    .frame(width: 72, height: 72)
                    .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
                    .padding(.top, 40)
                    .accessibilityHidden(true)

                Text("Connect to your own server")
                    .font(.largeTitle.bold())
                    .accessibilityAddTraits(.isHeader)

                VStack(alignment: .leading, spacing: 14) {
                    step(1, "In Home Assistant, open **Baby → Settings → Phone app**.")
                    step(2, "Add this phone. If you're doing that on this iPhone, tap **Open in Naplet** and you're done.")
                    step(3, "Otherwise tap **Copy setup link**, get it onto this phone (AirDrop, Notes…), and paste it here.")
                }

                PasteButton(payloadType: String.self) { strings in
                    guard let text = strings.first else { return }
                    Task { @MainActor in await model.pair(with: text) }
                }
                .disabled(model.checking)

                DisclosureGroup("Type or paste it yourself", isExpanded: $showManual) {
                    VStack(alignment: .leading, spacing: 10) {
                        TextField("babytracker://pair?…", text: $manual, axis: .vertical)
                            .accessibilityLabel("Setup link")
                            .font(.footnote.monospaced())
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .lineLimit(3...6)
                            .padding(10)
                            .background(Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 10))
                        Button("Connect") {
                            Task { await model.pair(with: manual) }
                        }
                        .buttonStyle(.borderedProminent)
                        .disabled(manual.isEmpty || model.checking)
                    }
                    .padding(.top, 8)
                }

                if model.checking {
                    ProgressView("Checking the connection…")
                }

                Text("Away from home? Make sure your VPN is connected first. The app talks directly to your server.")
                    .font(.footnote)
                    .foregroundStyle(.secondary)

                Divider().padding(.vertical, 4)
                Text("This is only for people who run their own server. Without one, Naplet keeps the log on this iPhone and backs it up to iCloud.")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                Button("Keep the log on this iPhone") { model.setLocal(true) }
                    .buttonStyle(.bordered)
            }
            .padding(24)
        }
    }

    private func step(_ n: Int, _ text: LocalizedStringKey) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            Text("\(n)")
                .font(.subheadline.bold())
                .frame(width: 26, height: 26)
                .background(Color.accentColor.opacity(0.15), in: Circle())
            Text(text)
        }
        .accessibilityElement(children: .combine)
    }
}
