import FullSetupKit
import SwiftUI

/// Draws one screen's content. It holds what the person is typing and
/// nothing else: what a screen says and what a button means come from
/// `Content`, and what happens next comes from the model.
struct SetupView: View {
    let model: SetupModel
    @Environment(\.colorScheme) private var colorScheme
    @State private var typed = ""
    @State private var typedAgain = ""
    @State private var agreed = false
    @FocusState private var fieldFocused: Bool

    var body: some View {
        let content = model.content
        let theme = Theme.current(colorScheme)
        HStack(alignment: .center, spacing: Spacing.window) {
            ShadeView(position: content.shade)
            VStack(alignment: .leading, spacing: Spacing.medium) {
                Text(content.title)
                    .font(.title.weight(.semibold))
                    .accessibilityAddTraits(.isHeader)
                if !content.steps.isEmpty { steps(content.steps) }
                ForEach(content.paragraphs, id: \.self) { paragraph in
                    Text(paragraph).font(.body)
                }
                progress(content.progress, theme: theme)
                fields(content.field, theme: theme)
                if let agreement = content.agreement {
                    Toggle(agreement, isOn: $agreed)
                        .toggleStyle(.checkbox)
                        .font(.body.weight(.medium))
                }
                buttons(content, theme: theme)
            }
            .frame(width: Layout.textWidth, alignment: .leading)
            .fixedSize(horizontal: false, vertical: true)
            .textSelection(.enabled)
        }
        .foregroundStyle(theme.text)
        .padding(Spacing.window)
        .frame(minWidth: Layout.windowWidth, minHeight: Layout.windowHeight)
        .background(theme.ground)
        .animation(Motion.fade, value: model.screen)
        .onChange(of: model.screen) {
            // A new screen starts clean: no leftover tick, no leftover password.
            typed = ""
            typedAgain = ""
            agreed = false
            fieldFocused = model.content.field != .none
        }
    }

    private func steps(_ steps: [String]) -> some View {
        VStack(alignment: .leading, spacing: Spacing.small) {
            ForEach(Array(steps.enumerated()), id: \.offset) { index, step in
                HStack(alignment: .firstTextBaseline, spacing: Spacing.small) {
                    Text("\(index + 1).").monospacedDigit().font(.body.weight(.medium))
                    Text(step).font(.body)
                }
                .accessibilityElement(children: .combine)
            }
        }
    }

    @ViewBuilder
    private func progress(_ progress: Content.Progress, theme: Theme) -> some View {
        switch progress {
        case .none:
            EmptyView()
        case .waiting:
            ProgressView()
                .controlSize(.small)
                .tint(theme.buttonFill)
                .accessibilityLabel("Working")
        case .fraction(let fraction):
            ProgressView(value: fraction)
                .tint(theme.buttonFill)
                .accessibilityLabel("Progress")
                .accessibilityValue("\(Int((fraction * 100).rounded())) percent")
        }
    }

    @ViewBuilder
    private func fields(_ field: Content.Field, theme: Theme) -> some View {
        if field != .none {
            VStack(alignment: .leading, spacing: Spacing.small) {
                SecureField("Password", text: $typed)
                    .focused($fieldFocused)
                    .accessibilityLabel(field == .newPassword ? "New password" : "Backup password")
                if field == .newPassword {
                    SecureField("Password again", text: $typedAgain)
                        .accessibilityLabel("New password again")
                }
            }
            .textFieldStyle(.roundedBorder)
            .onSubmit { if passwordReady(field) { model.send(.submitPassword, typed: typed) } }
        }
    }

    private func passwordReady(_ field: Content.Field) -> Bool {
        switch field {
        case .none: true
        case .password: !typed.isEmpty
        case .newPassword: !typed.isEmpty && typed == typedAgain
        }
    }

    private func buttons(_ content: Content, theme: Theme) -> some View {
        HStack(spacing: Spacing.medium) {
            if let primary = content.primary {
                Button(primary.label) { model.send(primary.action, typed: typed) }
                    .buttonStyle(ShadeButtonStyle(theme: theme, prominent: true))
                    .disabled(!passwordReady(content.field) || (content.agreement != nil && !agreed))
                    // Return never triggers the erase; that takes a click.
                    .keyboardShortcut(content.agreement == nil ? .defaultAction : nil)
            }
            if let secondary = content.secondary {
                Button(secondary.label) { model.send(secondary.action, typed: typed) }
                    .buttonStyle(ShadeButtonStyle(theme: theme, prominent: false))
            }
        }
        .padding(.top, Spacing.small)
    }
}

/// Buttons in the brand's shape and colours, sentence case, no system blue.
struct ShadeButtonStyle: ButtonStyle {
    let theme: Theme
    let prominent: Bool
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.body.weight(.medium))
            .padding(.horizontal, Spacing.medium)
            .padding(.vertical, Spacing.small)
            .foregroundStyle(prominent ? theme.buttonText : theme.text)
            .background(
                RoundedRectangle(cornerRadius: Radius.control, style: .continuous)
                    .fill(prominent ? theme.buttonFill : Color.clear)
            )
            .overlay(
                RoundedRectangle(cornerRadius: Radius.control, style: .continuous)
                    .stroke(prominent ? Color.clear : theme.edge)
            )
            // Off is the same colour at reduced opacity, never grey or red.
            .opacity(isEnabled ? (configuration.isPressed ? 0.8 : 1) : 0.4)
            .contentShape(RoundedRectangle(cornerRadius: Radius.control, style: .continuous))
    }
}
