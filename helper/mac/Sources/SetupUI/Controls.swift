import FullSetupKit
import SwiftUI

/// Turns the `**…**` and link marks in a screen's words into type: the exact
/// words to look for on the iPhone are set heavier, and a link is underlined.
enum Marked {
    static func text(_ source: String) -> AttributedString {
        let options = AttributedString.MarkdownParsingOptions(interpretedSyntax: .inlineOnlyPreservingWhitespace)
        guard var marked = try? AttributedString(markdown: source, options: options) else { return AttributedString(source) }
        for run in marked.runs where run.link != nil {
            marked[run.range].underlineStyle = .single
        }
        return marked
    }
}

/// Where the person is in the setup: four named parts, the current one marked.
struct StageTrail: View {
    let current: Stage?
    let theme: Theme

    var body: some View {
        HStack(alignment: .top, spacing: Spacing.small) {
            ForEach(Stage.allCases, id: \.self) { stage in
                let reached = current.map { stage.rawValue <= $0.rawValue } ?? false
                VStack(alignment: .leading, spacing: Spacing.small) {
                    Capsule()
                        .fill(reached ? theme.accent : theme.edge)
                        .frame(height: Spacing.hair)
                    Text(stage.label)
                        .font(stage == current ? Typography.labelStrong : Typography.label)
                        .foregroundStyle(stage == current ? theme.text : theme.quiet)
                        .lineLimit(1)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        // Before the setup starts, and at a stop, there is no place to show.
        .opacity(current == nil ? 0 : 1)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(current.map { "Part \($0.rawValue + 1) of \(Stage.allCases.count): \($0.label)" } ?? "")
        .accessibilityHidden(current == nil)
    }
}

/// The numbered steps of the plan.
struct StepList: View {
    let steps: [String]
    let theme: Theme

    var body: some View {
        VStack(alignment: .leading, spacing: Spacing.snug) {
            ForEach(Array(steps.enumerated()), id: \.offset) { index, step in
                HStack(alignment: .firstTextBaseline, spacing: Spacing.snug) {
                    Text("\(index + 1)")
                        .font(Typography.labelStrong)
                        .monospacedDigit()
                        .frame(width: Layout.stepDisc, height: Layout.stepDisc)
                        .background(Circle().fill(theme.well))
                    Text(Marked.text(step))
                        .font(Typography.body)
                        .lineSpacing(Typography.bodyLeading)
                }
                .accessibilityElement(children: .combine)
            }
        }
    }
}

/// What the person accepts before going on. Full size and set apart, so it is read and
/// not skimmed past.
struct CautionBox: View {
    let cautions: Content.Cautions
    let theme: Theme

    var body: some View {
        VStack(alignment: .leading, spacing: Spacing.small) {
            Text(cautions.heading)
                .font(Typography.bodyStrong)
                .accessibilityAddTraits(.isHeader)
            ForEach(cautions.items, id: \.self) { item in
                HStack(alignment: .firstTextBaseline, spacing: Spacing.small) {
                    Circle().fill(theme.text).frame(width: 5, height: 5).offset(y: -3).accessibilityHidden(true)
                    Text(Marked.text(item))
                        .font(Typography.body)
                        .lineSpacing(Typography.bodyLeading)
                }
            }
        }
        .padding(Spacing.medium)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: Radius.control).fill(theme.notice))
    }
}

/// What the person gets: each line led by a tick.
struct PointList: View {
    let points: [String]
    let theme: Theme

    var body: some View {
        VStack(alignment: .leading, spacing: Spacing.snug) {
            ForEach(points, id: \.self) { point in
                HStack(alignment: .firstTextBaseline, spacing: Spacing.snug) {
                    Image(systemName: "checkmark")
                        .font(.system(size: 11, weight: .bold))
                        .foregroundStyle(theme.onAccent)
                        .frame(width: Layout.stepDisc, height: Layout.stepDisc)
                        .background(Circle().fill(theme.accent))
                        .accessibilityHidden(true)
                    Text(Marked.text(point))
                        .font(Typography.body)
                        .lineSpacing(Typography.bodyLeading)
                }
            }
        }
    }
}

/// How far along a long job is, with the number beside it.
struct ProgressBar: View {
    let fraction: Double
    let theme: Theme

    var body: some View {
        let clamped = min(1, max(0, fraction))
        HStack(spacing: Spacing.snug) {
            GeometryReader { proxy in
                ZStack(alignment: .leading) {
                    Capsule().fill(theme.edge)
                    Capsule().fill(theme.accent)
                        .frame(width: max(Layout.barHeight, proxy.size.width * clamped))
                }
            }
            .frame(height: Layout.barHeight)
            Text("\(Int((clamped * 100).rounded()))%")
                .font(Typography.label)
                .monospacedDigit()
        }
        .animation(Motion.fade, value: clamped)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Progress")
        .accessibilityValue("\(Int((clamped * 100).rounded())) percent")
    }
}

/// Waiting on the iPhone or the person: a ring that turns. With Reduce
/// Motion it stays still.
struct WaitingRing: View {
    let theme: Theme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var turning = false

    var body: some View {
        ZStack {
            Circle().stroke(theme.edge, lineWidth: 2.5)
            Circle().trim(from: 0, to: 0.3)
                .stroke(theme.accent, style: StrokeStyle(lineWidth: 2.5, lineCap: .round))
                .rotationEffect(.degrees(turning ? 360 : 0))
        }
        .frame(width: Layout.ring, height: Layout.ring)
        .onAppear {
            guard !reduceMotion else { return }
            withAnimation(Motion.turn) { turning = true }
        }
        .accessibilityLabel("Working")
    }
}

/// Back and forward through the screens already passed, in the room above the words.
/// Each is there only when there is somewhere to go, and says where in a word.
struct LeafButtons: View {
    let leaf: Leaf
    let theme: Theme
    let send: (Action) -> Void

    var body: some View {
        HStack(spacing: Spacing.medium) {
            if leaf.back {
                Button { send(.back) } label: { Label("Back", systemImage: "chevron.left") }
                    .keyboardShortcut("[", modifiers: .command)
            }
            if leaf.forward {
                Button { send(.forward) } label: {
                    Label("Forward", systemImage: "chevron.right").labelStyle(TrailingIcon())
                }
                .keyboardShortcut("]", modifiers: .command)
            }
        }
        .buttonStyle(.plain)
        .font(Typography.labelStrong)
        .foregroundStyle(theme.accent)
        .frame(height: Layout.leafButton)
    }
}

/// A label with its picture after its words.
private struct TrailingIcon: LabelStyle {
    func makeBody(configuration: Configuration) -> some View {
        HStack(spacing: Spacing.hair) {
            configuration.title
            configuration.icon
        }
    }
}

/// A field to type into: a soft well with a clear edge, and the accent around
/// it while it has the keyboard.
struct WellFieldStyle: TextFieldStyle {
    let theme: Theme
    @FocusState private var focused: Bool

    func _body(configuration: TextField<Self._Label>) -> some View {
        let shape = RoundedRectangle(cornerRadius: Radius.control, style: .continuous)
        configuration
            .textFieldStyle(.plain)
            .font(Typography.body)
            .focused($focused)
            .padding(.horizontal, Spacing.snug)
            .frame(height: Layout.controlHeight)
            .background(shape.fill(theme.well))
            .overlay(shape.strokeBorder(focused ? theme.accent : theme.outline, lineWidth: focused ? 2 : 1))
    }
}

/// The one thing the person ticks: a whole row to click, with a tick box in
/// the brand's shape.
struct TickStyle: ToggleStyle {
    let theme: Theme

    func makeBody(configuration: Configuration) -> some View {
        let box = RoundedRectangle(cornerRadius: Radius.tick, style: .continuous)
        let row = RoundedRectangle(cornerRadius: Radius.control, style: .continuous)
        Button { configuration.isOn.toggle() } label: {
            HStack(spacing: Spacing.snug) {
                ZStack {
                    box.fill(configuration.isOn ? theme.accent : Color.clear)
                    box.strokeBorder(configuration.isOn ? theme.accent : theme.outline, lineWidth: 1.5)
                    Image(systemName: "checkmark")
                        .font(.system(size: 12, weight: .bold))
                        .foregroundStyle(theme.onAccent)
                        .opacity(configuration.isOn ? 1 : 0)
                }
                .frame(width: Layout.tick, height: Layout.tick)
                configuration.label.font(Typography.bodyStrong)
                Spacer(minLength: 0)
            }
            .padding(Spacing.snug)
            .background(row.fill(theme.well.opacity(configuration.isOn ? 1 : 0.5)))
            .contentShape(row)
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(configuration.isOn ? .isSelected : [])
        .accessibilityValue(configuration.isOn ? "Ticked" : "Not ticked")
    }
}

/// Buttons in the brand's shape and colours, sentence case, no system blue.
struct ShadeButtonStyle: ButtonStyle {
    let theme: Theme
    let prominent: Bool
    @Environment(\.isEnabled) private var isEnabled
    @State private var hovering = false

    func makeBody(configuration: Configuration) -> some View {
        let shape = RoundedRectangle(cornerRadius: Radius.control, style: .continuous)
        configuration.label
            .font(Typography.button)
            .padding(.horizontal, prominent ? Spacing.large : Spacing.medium)
            .frame(height: Layout.controlHeight)
            .foregroundStyle(prominent ? theme.onAccent : theme.text)
            .background(shape.fill(prominent ? theme.accent : (hovering ? theme.well : Color.clear)))
            .overlay(shape.strokeBorder(prominent ? Color.clear : theme.outline, lineWidth: 1))
            // Off is the same colour at reduced opacity, never grey or red.
            .opacity(isEnabled ? (configuration.isPressed ? 0.8 : (prominent && hovering ? 0.92 : 1)) : 0.4)
            .contentShape(shape)
            .onHover { hovering = $0 && isEnabled }
    }
}
