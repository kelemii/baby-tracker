import AppIntents

/// Logging with Siri and the Shortcuts app. The work is done by QuickLog; these
/// only ask for what is missing and say what was logged.

struct ChildEntity: AppEntity {
    static let typeDisplayRepresentation: TypeDisplayRepresentation = "Child"
    static let defaultQuery = ChildQuery()
    let id: String
    let name: String
    var displayRepresentation: DisplayRepresentation { DisplayRepresentation(title: "\(name)") }

    init(_ child: QuickLog.Child) { id = String(child.id); name = child.name }
}

struct ChildQuery: EntityStringQuery {
    func entities(for identifiers: [String]) async throws -> [ChildEntity] {
        try await suggestedEntities().filter { identifiers.contains($0.id) }
    }
    func entities(matching string: String) async throws -> [ChildEntity] {
        try await suggestedEntities().filter { $0.name.localizedCaseInsensitiveContains(string) }
    }
    func suggestedEntities() async throws -> [ChildEntity] { try await QuickLog.children().map(ChildEntity.init) }
}

enum DiaperKind: String, AppEnum {
    case wet, dirty, mixed, dry
    static let typeDisplayRepresentation: TypeDisplayRepresentation = "Diaper"
    static let caseDisplayRepresentations: [DiaperKind: DisplayRepresentation] = [
        .wet: "Wet", .dirty: "Dirty", .mixed: DisplayRepresentation(title: "Both", synonyms: ["Wet and dirty"]), .dry: "Dry",
    ]
}

enum BottleContents: String, AppEnum {
    case formula, breastmilk, mixed
    static let typeDisplayRepresentation: TypeDisplayRepresentation = "Contents"
    static let caseDisplayRepresentations: [BottleContents: DisplayRepresentation] = [
        .formula: "Formula", .breastmilk: DisplayRepresentation(title: "Milk", synonyms: ["Breast milk"]), .mixed: "Mixed",
    ]
}

enum NursingSide: String, AppEnum {
    case left, right
    static let typeDisplayRepresentation: TypeDisplayRepresentation = "Side"
    static let caseDisplayRepresentations: [NursingSide: DisplayRepresentation] = [.left: "Left", .right: "Right"]
}

/// Which child: the one named, the only one there is, or the one Siri asks for.
/// `off` is said when none of them has this switched on.
private func choose(_ parameter: IntentParameter<ChildEntity?>, _ named: ChildEntity?, _ all: [QuickLog.Child],
                    where allowed: (QuickLog.Child) -> Bool = { _ in true }) throws -> QuickLog.Child {
    if let named {
        guard let child = all.first(where: { String($0.id) == named.id }) else {
            throw QuickLog.Problem("\(named.name) is no longer in Naplet.")
        }
        return child // if it is switched off for this child, QuickLog says so
    }
    guard let first = all.first else { throw QuickLog.Problem("Open Naplet and add your baby first.") }
    let some = all.filter(allowed)
    if some.count > 1 { throw parameter.needsDisambiguationError(among: some.map(ChildEntity.init), dialog: "Which child?") }
    return some.first ?? first
}

struct LogBottleIntent: AppIntent {
    static let title: LocalizedStringResource = "Log a bottle"
    static let description = IntentDescription("Logs a bottle given now. Without contents, it is the same as the last bottle.")
    @Parameter(title: "Amount", description: "In the unit Naplet is set to") var amount: Double?
    @Parameter(title: "Contents") var contents: BottleContents?
    @Parameter(title: "Child") var child: ChildEntity?
    static var parameterSummary: some ParameterSummary { Summary("Log a bottle of \(\.$amount)") { \.$contents; \.$child } }

    func perform() async throws -> some IntentResult & ProvidesDialog {
        let who = try choose($child, child, try await QuickLog.children())
        let state = try await QuickLog.state(who.id), unit = QuickLog.volumeUnit(state)
        guard let amount else { throw $amount.needsValueError(unit == "ml" ? "How many milliliters?" : "How many ounces?") }
        guard let what = contents?.rawValue ?? QuickLog.lastContents(state) else { throw $contents.needsValueError("Formula or milk?") }
        // "120" said with ounces set, for example
        if try QuickLog.millilitres(amount, unit) > 500 {
            try await requestConfirmation(result: .result(dialog: "That's \(QuickLog.amountText(amount, unit)). Log it?"))
        }
        let said = try await QuickLog.bottle(who, amount: amount, unit: unit, contents: what)
        return .result(dialog: "\(said)")
    }
}

struct LogDiaperIntent: AppIntent {
    static let title: LocalizedStringResource = "Log a diaper"
    static let description = IntentDescription("Logs a diaper changed now.")
    @Parameter(title: "Kind", requestValueDialog: "Wet, dirty, both or dry?") var kind: DiaperKind
    @Parameter(title: "Child") var child: ChildEntity?
    static var parameterSummary: some ParameterSummary { Summary("Log a \(\.$kind) diaper") { \.$child } }

    func perform() async throws -> some IntentResult & ProvidesDialog {
        let who = try choose($child, child, try await QuickLog.children())
        let said = try await QuickLog.diaper(who, kind: kind.rawValue)
        return .result(dialog: "\(said)")
    }
}

struct LogPumpingIntent: AppIntent {
    static let title: LocalizedStringResource = "Log pumping"
    static let description = IntentDescription("Logs the total pumped just now.")
    @Parameter(title: "Amount", description: "In the unit Naplet is set to") var amount: Double?
    @Parameter(title: "Child") var child: ChildEntity?
    static var parameterSummary: some ParameterSummary { Summary("Log \(\.$amount) pumped") { \.$child } }

    func perform() async throws -> some IntentResult & ProvidesDialog {
        let who = try choose($child, child, try await QuickLog.children(), where: \.pumping)
        guard who.pumping else { throw QuickLog.off("Pumping", who) }
        let unit = QuickLog.volumeUnit(try await QuickLog.state(who.id))
        guard let amount else { throw $amount.needsValueError(unit == "ml" ? "How many milliliters?" : "How many ounces?") }
        if try QuickLog.millilitres(amount, unit) > 500 {
            try await requestConfirmation(result: .result(dialog: "That's \(QuickLog.amountText(amount, unit)). Log it?"))
        }
        let said = try await QuickLog.pumping(who, amount: amount, unit: unit)
        return .result(dialog: "\(said)")
    }
}

// The four below are LiveActivityIntents: iOS then lets them start one while the
// app is not open.

struct StartSleepIntent: LiveActivityIntent {
    static let title: LocalizedStringResource = "Start sleep"
    static let description = IntentDescription("Starts the sleep timer.")
    @Parameter(title: "Child") var child: ChildEntity?
    static var parameterSummary: some ParameterSummary { Summary("Start sleep") { \.$child } }

    func perform() async throws -> some IntentResult & ProvidesDialog {
        let said = try await QuickLog.startSleep(try choose($child, child, try await QuickLog.children()))
        return .result(dialog: "\(said)")
    }
}

struct StartNursingIntent: LiveActivityIntent {
    static let title: LocalizedStringResource = "Start nursing"
    static let description = IntentDescription("Starts the nursing timer on a side, or changes to that side.")
    @Parameter(title: "Side") var side: NursingSide?
    @Parameter(title: "Child") var child: ChildEntity?
    static var parameterSummary: some ParameterSummary { Summary("Start nursing on the \(\.$side)") { \.$child } }

    func perform() async throws -> some IntentResult & ProvidesDialog {
        let who = try choose($child, child, try await QuickLog.children(), where: \.nursing)
        guard let side else {
            guard who.nursing else { throw QuickLog.off("Nursing", who) }
            let last = (try await QuickLog.state(who.id)["last"] as? [String: Any])?["nursing"] as? [String: Any]
            let ended = last.flatMap { QuickLog.turns($0, now: QuickLog.ms(Date())).last(where: { $0.side != nil })?.side }
            throw $side.needsValueError(ended.map { "Which side? Last time ended on the \($0)." } ?? "Which side?")
        }
        let said = try await QuickLog.nurse(who, side: side.rawValue)
        return .result(dialog: "\(said)")
    }
}

/// Stops the one timer of this kind that is running; asks if there are several.
private func stop(_ type: String, _ parameter: IntentParameter<ChildEntity?>, _ named: ChildEntity?) async throws -> String {
    let what = type == "sleep" ? "sleep" : "nursing"
    let on = try await QuickLog.running().filter { $0.type == type && (named == nil || String($0.child.id) == named?.id) }
    guard let first = on.first else { throw QuickLog.Problem("No \(what) timer is running\(named.map { " for \($0.name)" } ?? "").") }
    if Set(on.map(\.child.id)).count > 1 {
        throw parameter.needsDisambiguationError(among: on.map { ChildEntity($0.child) }, dialog: "Which child?")
    }
    return try await QuickLog.stop(first)
}

struct StopSleepIntent: LiveActivityIntent {
    static let title: LocalizedStringResource = "Stop sleep"
    static let description = IntentDescription("Stops the sleep timer.")
    @Parameter(title: "Child") var child: ChildEntity?
    static var parameterSummary: some ParameterSummary { Summary("Stop sleep") { \.$child } }

    func perform() async throws -> some IntentResult & ProvidesDialog {
        let said = try await stop("sleep", $child, child)
        return .result(dialog: "\(said)")
    }
}

struct StopNursingIntent: LiveActivityIntent {
    static let title: LocalizedStringResource = "Stop nursing"
    static let description = IntentDescription("Stops the nursing timer.")
    @Parameter(title: "Child") var child: ChildEntity?
    static var parameterSummary: some ParameterSummary { Summary("Stop nursing") { \.$child } }

    func perform() async throws -> some IntentResult & ProvidesDialog {
        let said = try await stop("nursing", $child, child)
        return .result(dialog: "\(said)")
    }
}

struct NapletShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(intent: LogBottleIntent(), phrases: [
            "Log a bottle in \(.applicationName)", "Log a \(.applicationName) bottle", "Log a bottle for \(\.$child) in \(.applicationName)",
        ], shortTitle: "Log a bottle", systemImageName: "waterbottle")
        AppShortcut(intent: LogDiaperIntent(), phrases: [
            "Log a diaper in \(.applicationName)", "Log a \(\.$kind) diaper in \(.applicationName)", "Log a diaper for \(\.$child) in \(.applicationName)",
        ], shortTitle: "Log a diaper", systemImageName: "drop")
        AppShortcut(intent: StartSleepIntent(), phrases: [
            "Start sleep in \(.applicationName)", "Start a nap in \(.applicationName)", "Start sleep for \(\.$child) in \(.applicationName)",
        ], shortTitle: "Start sleep", systemImageName: "moon.zzz")
        AppShortcut(intent: StopSleepIntent(), phrases: [
            "Stop sleep in \(.applicationName)", "End the nap in \(.applicationName)", "Stop sleep for \(\.$child) in \(.applicationName)",
        ], shortTitle: "Stop sleep", systemImageName: "sun.max")
        AppShortcut(intent: StartNursingIntent(), phrases: [
            "Start nursing in \(.applicationName)", "Start nursing on the \(\.$side) in \(.applicationName)",
        ], shortTitle: "Start nursing", systemImageName: "timer")
        AppShortcut(intent: StopNursingIntent(), phrases: [
            "Stop nursing in \(.applicationName)", "Stop nursing for \(\.$child) in \(.applicationName)",
        ], shortTitle: "Stop nursing", systemImageName: "stop.circle")
        AppShortcut(intent: LogPumpingIntent(), phrases: [
            "Log pumping in \(.applicationName)", "Log pumping for \(\.$child) in \(.applicationName)",
        ], shortTitle: "Log pumping", systemImageName: "drop.circle")
    }
}
