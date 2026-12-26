import ActivityKit
import AppIntents
import SwiftUI
import WidgetKit

/// Draws the Live Activity for a running sleep or nursing (see Shared/TimerActivity).
struct TimerActivityWidget: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: TimerActivity.self) { context in
            VStack(spacing: 10) {
                HStack(alignment: .center) {
                    VStack(alignment: .leading, spacing: 2) {
                        TimerTitle(attributes: context.attributes, state: context.state).font(.headline)
                        Text("since \(context.state.started.formatted(date: .omitted, time: .shortened))")
                            .font(.caption).foregroundStyle(.secondary)
                    }
                    Spacer(minLength: 8)
                    TimerClock(state: context.state).font(.system(.largeTitle, design: .rounded).weight(.bold))
                        .multilineTextAlignment(.trailing).frame(width: 150, alignment: .trailing)
                }
                TimerButtons(attributes: context.attributes, state: context.state)
            }
            .padding(16)
            .activityBackgroundTint(nil)
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    TimerTitle(attributes: context.attributes, state: context.state).font(.subheadline.weight(.semibold)).padding(.leading, 4)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    TimerClock(state: context.state).font(.title2.weight(.bold)).multilineTextAlignment(.trailing).padding(.trailing, 4)
                }
                DynamicIslandExpandedRegion(.bottom) {
                    TimerButtons(attributes: context.attributes, state: context.state)
                }
            } compactLeading: {
                Text(context.attributes.icon(context.state)).accessibilityLabel(context.state.label)
            } compactTrailing: {
                TimerClock(state: context.state).multilineTextAlignment(.trailing).frame(maxWidth: 62)
            } minimal: {
                Text(context.attributes.icon(context.state)).accessibilityLabel(context.state.label)
            }
        }
    }
}

private extension TimerActivity {
    func icon(_ state: QuickLog.TimerState) -> String { type == "nursing" ? "🤱" : state.phase == "awake" ? "👀" : "😴" }
}

private extension QuickLog.TimerState {
    var label: String {
        ["asleep": "Asleep", "awake": "Night wake", "left": "Nursing, left", "right": "Nursing, right", "paused": "Nursing, paused"][phase] ?? "Nursing"
    }
}

private struct TimerTitle: View {
    let attributes: TimerActivity
    let state: QuickLog.TimerState
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(attributes.child).foregroundStyle(.secondary).font(.caption).lineLimit(1)
            Text("\(attributes.icon(state)) \(state.label)").lineLimit(1).minimumScaleFactor(0.8).accessibilityLabel(state.label)
        }
    }
}

private struct TimerClock: View {
    let state: QuickLog.TimerState
    var body: some View {
        Group {
            if let paused = state.paused {
                Text(Duration.seconds(paused).formatted(.time(pattern: paused < 3600 ? .minuteSecond : .hourMinuteSecond)))
            } else {
                Text(state.since, style: .timer)
            }
        }
        .monospacedDigit().lineLimit(1).minimumScaleFactor(0.6)
    }
}

private struct TimerButtons: View {
    private let purple = Color(red: 0.45, green: 0.22, blue: 0.78)
    let attributes: TimerActivity
    let state: QuickLog.TimerState
    var body: some View {
        HStack(spacing: 8) {
            if attributes.type == "nursing" {
                side("left", "Left")
                side("right", "Right")
                Button(intent: StopTimerIntent(entry: attributes.entry)) { Label("Stop", systemImage: "stop.fill").modifier(Wide()) }
                    .accessibilityLabel("Stop nursing")
                    .tint(purple)
            } else if state.phase == "awake" {
                Button(intent: NightWakeIntent(entry: attributes.entry, awake: false)) { Label("Back asleep", systemImage: "moon.zzz.fill").modifier(Wide()) }
                    .tint(purple)
            } else {
                // no Stop here: a sleep is ended in the app or with Siri, not by a stray touch at night
                Button(intent: NightWakeIntent(entry: attributes.entry, awake: true)) { Label("Awake", systemImage: "eye.fill").modifier(Wide()) }
                    .accessibilityHint("Logs a night wake. The sleep goes on.")
                    .tint(Color(red: 0.60, green: 0.33, blue: 0.02))
            }
        }
        .buttonStyle(.borderedProminent)
    }

    /// The side in use pauses; the other one switches to it.
    private func side(_ side: String, _ name: String) -> some View {
        let on = state.phase == side
        return Button(intent: NursingSideIntent(entry: attributes.entry, side: side, pause: on)) {
            Label(name, systemImage: on ? "pause.fill" : "play.fill").modifier(Wide())
        }
        .tint(on ? Color(red: 0.78, green: 0.12, blue: 0.38) : Color(red: 0.34, green: 0.34, blue: 0.37)) // white text needs these dark
        .accessibilityLabel(on ? "Pause, \(name) side" : "Nurse on the \(side)")
    }
}

private struct Wide: ViewModifier {
    func body(content: Content) -> some View {
        content.font(.subheadline.weight(.semibold)).lineLimit(1).minimumScaleFactor(0.7).frame(maxWidth: .infinity, minHeight: 28)
    }
}
