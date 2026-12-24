import SwiftUI
import UIKit

/// What each person a child is shared with may do. Inviting and removing
/// people is done in Apple's share sheet.
struct PeopleView: View {
    let babyID: Int64
    let childName: String
    @State private var people: [CloudSync.Person]?
    @State private var problem: String?
    @State private var saving = false
    @State private var petName: String?
    @State private var petShared = false
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List {
                if let people {
                    if people.isEmpty {
                        Text("\(childName) isn't shared with anyone yet. Use Share to invite someone.")
                    }
                    ForEach(people) { person in
                        if person.joined {
                            Picker(person.name, selection: Binding(
                                get: { person.role },
                                set: { change(person, to: $0) })) {
                                Text("Full access").tag(CloudSync.Role.full)
                                Text("Add only").tag(CloudSync.Role.add)
                                Text("View only").tag(CloudSync.Role.view)
                            }
                            .disabled(saving)
                        } else {
                            VStack(alignment: .leading) {
                                Text(person.name)
                                Text("Invited, not joined yet").font(.footnote).foregroundStyle(.secondary)
                            }
                        }
                    }
                    Section {
                    } footer: {
                        Text("Full access: add, edit and delete anything (only you can delete \(childName)).\nAdd only: log new things, and change or delete only what they logged. They can also end a running sleep or nursing.\nView only: see the log.\nSet this after someone has joined; until then an invitation that allows changes gives full access.")
                    }
                } else if problem == nil {
                    ProgressView()
                }
                if let petName {
                    Section {
                        Toggle("Share \(petName)'s feeding reminder", isOn: Binding(
                            get: { petShared },
                            set: { on in
                                petShared = on
                                try? LocalAPI.setPetShared(on, babyID: babyID)
                                CloudSync.shared.push()
                                NotificationCenter.default.post(name: CloudSync.changed, object: nil)
                            }))
                    }
                }
                if let problem { Text(problem).foregroundStyle(.red) }
            }
            .navigationTitle("Who can do what")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { Button("Done") { dismiss() } }
            .task { await load() }
        }
    }

    private func load() async {
        let prefs = (try? LocalAPI.prefs()) ?? [:]
        if prefs["pet_time"] != nil || prefs["pet_name"] != nil { petName = prefs["pet_name"] as? String ?? "the pet" }
        petShared = (try? LocalAPI.isPetShared(babyID)) ?? false
        do {
            people = try await CloudSync.shared.people(babyID: babyID)
        } catch {
            problem = "Couldn't load: \(error.localizedDescription)"
        }
    }

    private func change(_ person: CloudSync.Person, to role: CloudSync.Role) {
        saving = true
        problem = nil
        Task {
            do {
                try await CloudSync.shared.setRole(role, for: person.id, babyID: babyID)
            } catch {
                problem = "Couldn't change that: \(error.localizedDescription)"
            }
            await load()
            saving = false
        }
    }
}
