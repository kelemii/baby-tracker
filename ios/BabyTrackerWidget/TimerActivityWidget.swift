import ActivityKit
import AppIntents
import SwiftUI
import WidgetKit

/// Draws the Live Activity for a running sleep or nursing (see Shared/TimerActivity).
struct TimerActivityWidget: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: TimerActivity.self) { context in
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 2) {
                    TimerTitle(attributes: context.attributes, state: context.state).font(.subheadline.weight(.semibold))
                    TimerClock(state: context.state).font(.system(.largeTitle, design: .rounded).weight(.bold))
                    Text("since \(context.state.started.formatted(date: .omitted, time: .shortened))")
                        .font(.caption).foregroundStyle(.secondary)
                }
                Spacer(minLength: 0)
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
    let attributes: TimerActivity
    let state: QuickLog.TimerState
    var body: some View {
        HStack(spacing: 8) {
            if attributes.type == "nursing" {
                side("left", "L", "Left")
                side("right", "R", "Right")
            }
            Button(intent: StopTimerIntent(entry: attributes.entry)) { Text("Stop").fontWeight(.semibold).frame(minHeight: 30) }
                .tint(.purple)
        }
        .buttonStyle(.borderedProminent)
    }

    /// The side in use pauses; the other one switches to it.
    private func side(_ side: String, _ short: String, _ name: String) -> some View {
        let on = state.phase == side
        return Button(intent: NursingSideIntent(entry: attributes.entry, side: on ? "pause" : side)) {
            HStack(spacing: 3) {
                if on { Image(systemName: "pause.fill").imageScale(.small) }
                Text(short).fontWeight(.semibold)
            }.frame(minWidth: 22, minHeight: 30)
        }
        .tint(on ? .pink : .gray)
        .accessibilityLabel(on ? "Pause, \(name) side" : "Nurse on the \(side)")
    }
}
