import FullSetupKit
import AppKit
import SwiftUI

/// The window's contents: the screen the model is on, with its buttons wired
/// back to the model.
public struct SetupView: View {
    private let model: SetupModel

    public init(model: SetupModel) { self.model = model }

    public var body: some View {
        ScreenView(screen: model.screen, leaf: Leaf(back: model.canGoBack, forward: model.canGoForward)) { action, typed in
            model.send(action, typed: typed)
        }
        // The window hides its title bar and is a little taller than the screen asks for.
        // The screen takes all of it, edge to edge, and never leaves a strip of bare window.
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .ignoresSafeArea()
    }
}

/// Which ways the person can leaf through the screens already passed.
public struct Leaf: Equatable, Sendable {
    public var back = false
    public var forward = false

    public init(back: Bool = false, forward: Bool = false) { self.back = back; self.forward = forward }
}

/// Draws one screen. It holds what the person is typing and nothing else:
/// what a screen says and what a button means come from `Content`, and what
/// happens next is up to whoever is given the action.
public struct ScreenView: View {
    private let screen: Screen
    private let leaf: Leaf
    private let send: (Action, String) -> Void
    @Environment(\.colorScheme) private var colorScheme
    @State private var typed = ""
    @State private var typedAgain = ""
    @State private var agreed = false
    @State private var confirmRemoval = false
    @State private var confirmStop = false
    @FocusState private var fieldFocused: Bool

    /// Off only to measure: the words then take the height they ask for, so a test can tell
    /// whether a screen fits the window without scrolling.
    private let scrolls: Bool

    public init(screen: Screen, leaf: Leaf = Leaf(), send: @escaping (Action, String) -> Void) {
        self.init(screen: screen, leaf: leaf, scrolls: true, send: send)
    }

    init(screen: Screen, leaf: Leaf = Leaf(), scrolls: Bool, send: @escaping (Action, String) -> Void) {
        self.screen = screen
        self.leaf = leaf
        self.scrolls = scrolls
        self.send = send
    }

    public var body: some View {
        let content = Content(for: screen, passed: leaf.forward)
        let theme = Theme.current(colorScheme)
        HStack(spacing: 0) {
            WallView(position: content.shade, theme: theme)
                .overlay(alignment: .bottom) {
                    VStack(spacing: Spacing.small) {
                        Text(content.stage?.label ?? "Phone Shade Setup").font(.title2.weight(.semibold))
                        Text(orientation).font(Typography.body).multilineTextAlignment(.center)
                    }
                    .foregroundStyle(Palette.offWhite)
                    .padding(Spacing.large)
                }
            VStack(alignment: .leading, spacing: 0) {
                StageTrail(current: content.stage, theme: theme)
                    .frame(height: Layout.trailHeight, alignment: .top)
                // The buttons never leave the window: the window keeps one height, and words
                // that outgrow it scroll above them. Every screen is written to fit without.
                if scrolls {
                    ScrollView { words(content, theme: theme).frame(maxWidth: .infinity, alignment: .leading) }
                        .scrollBounceBehavior(.basedOnSize)
                        // Progress moving along a bar is the same screen, not a new one.
                        .id(content.title)
                        .transition(.opacity)
                        .padding(.bottom, Spacing.large)
                } else {
                    words(content, theme: theme)
                    Spacer(minLength: Spacing.large)
                }
                buttons(content, theme: theme)
            }
            .padding(.horizontal, Spacing.column)
            .padding(.top, Layout.topInset)
            .padding(.bottom, Layout.bottomInset)
            .frame(width: Layout.columnWidth, alignment: .leading)
        }
        .foregroundStyle(theme.text)
        .tint(theme.accent)
        .frame(minHeight: Layout.windowHeight, maxHeight: scrolls ? .infinity : nil)
        .background(theme.ground)
        .animation(Motion.fade, value: content.title)
        .onChange(of: screen) {
            // A new screen starts clean: no leftover tick, no leftover password.
            typed = ""
            typedAgain = ""
            agreed = false
            fieldFocused = content.field != .none
        }
        .alert("Remove this backup from your Mac?", isPresented: $confirmRemoval) {
            Button("Keep backup", role: .cancel) {}
            Button("Remove backup", role: .destructive) { if content.secondary?.action == .removeCopy { send(.removeCopy, "") } }
        } message: { Text("Make sure you’ve finished restoring your iPhone and checked your apps. You can’t undo this.") }
        .alert("Stop setup?", isPresented: $confirmStop) {
            Button("Continue setup", role: .cancel) {}
            Button("Stop setup") { if case .working(.copying, _) = screen { send(.quit, "") } }
        } message: { Text("Nothing has been erased. Open Phone Shade on your iPhone and tap Cancel setup to switch your settings back on.") }
        .onAppear { fieldFocused = content.field != .none }
    }

    private var orientation: String {
        switch screen {
        case .askSettings, .restoreOnPhone, .signInOnPhone, .backUpToICloud, .done: "On your iPhone"
        case .working, .connect(.restarting): "Keep your iPhone connected"
        case .confirmErase: "Review your backup"
        case .password: "On your Mac"
        default: "Advanced protection"
        }
    }

    private func words(_ content: Content, theme: Theme) -> some View {
        VStack(alignment: .leading, spacing: Spacing.medium) {
            Text(content.title)
                .font(Typography.title)
                .tracking(Typography.titleTracking)
                .lineSpacing(2)
                .accessibilityAddTraits(.isHeader)
                .padding(.bottom, Spacing.hair)
            ForEach(content.paragraphs, id: \.self) { paragraph in
                Text(Marked.text(paragraph))
                    .font(Typography.body)
                    .lineSpacing(Typography.bodyLeading)
            }
            if !content.points.isEmpty { PointList(points: content.points, theme: theme) }
            if !content.steps.isEmpty { StepList(steps: content.steps, theme: theme) }
            progress(content, theme: theme)
            fields(content.field, theme: theme)
            if let help = content.secondary, help.action == .forgotPassword {
                Button(help.label) { send(.forgotPassword, "") }.buttonStyle(.link)
            }
            if let cautions = content.cautions { CautionBox(cautions: cautions, theme: theme) }
            if let agreement = content.agreement {
                Toggle(agreement, isOn: $agreed)
                    .toggleStyle(TickStyle(theme: theme))
                    .padding(.top, Spacing.hair)
            }
            if !content.notes.isEmpty {
                if case .blocked(.findMyOn) = screen {
                    DisclosureGroup("I can’t change this setting") { notes(content.notes, theme: theme) }
                } else { notes(content.notes, theme: theme) }
            }
        }
        .fixedSize(horizontal: false, vertical: true)
        .textSelection(.enabled)
    }

    private func notes(_ notes: [String], theme: Theme) -> some View {
        VStack(alignment: .leading, spacing: Spacing.small) {
            Rectangle().fill(theme.edge).frame(height: 1).padding(.bottom, Spacing.hair)
            ForEach(notes, id: \.self) { note in
                Text(Marked.text(note))
                    .font(Typography.note)
                    .lineSpacing(Typography.noteLeading)
                    .foregroundStyle(theme.quiet)
            }
        }
        .padding(.top, Spacing.small)
    }

    @ViewBuilder
    private func progress(_ content: Content, theme: Theme) -> some View {
        switch content.progress {
        case .none:
            EmptyView()
        case .waiting:
            HStack(spacing: Spacing.snug) {
                WaitingRing(theme: theme)
                if let waitingFor = content.waitingFor {
                    Text(waitingFor).font(Typography.body).foregroundStyle(theme.quiet)
                } else if !content.doing.isEmpty {
                    DoingLine(lines: content.doing, theme: theme)
                }
            }
            .padding(.top, Spacing.hair)
        case .fraction(let fraction):
            ProgressBar(fraction: fraction, theme: theme).padding(.top, Spacing.hair)
        }
    }

    @ViewBuilder
    private func fields(_ field: Content.Field, theme: Theme) -> some View {
        if field != .none {
            VStack(alignment: .leading, spacing: Spacing.small) {
                SecureField("Password", text: $typed)
                    .focused($fieldFocused)
                    .textFieldStyle(WellFieldStyle(theme: theme))
                    .accessibilityLabel(field == .newPassword ? "New password" : "Backup password")
                if field == .newPassword {
                    SecureField("Same password again", text: $typedAgain)
                        .textFieldStyle(WellFieldStyle(theme: theme))
                        .accessibilityLabel("New password again")
                    // Keeps its line whether or not it has anything to say, so nothing jumps.
                    Text(Content.passwordsDiffer)
                        .font(Typography.note)
                        .foregroundStyle(theme.quiet)
                        .opacity(!typedAgain.isEmpty && typed != typedAgain ? 1 : 0)
                        .accessibilityHidden(typedAgain.isEmpty || typed == typedAgain)
                }
            }
            .onSubmit { if passwordReady(field) { send(.submitPassword, typed) } }
        }
    }

    private func passwordReady(_ field: Content.Field) -> Bool {
        switch field {
        case .none: true
        case .password: !typed.isEmpty
        case .newPassword: !typed.isEmpty && typed == typedAgain
        }
    }

    /// Always in the same place: the way on at the trailing edge, the other
    /// choice beside it.
    private func buttons(_ content: Content, theme: Theme) -> some View {
        HStack(spacing: Spacing.snug) {
            // The way back is a button like the others, at the leading edge of their row.
            // The way forward again is each screen's own button.
            if leaf.back {
                Button("Back") { send(.back, "") }
                    .buttonStyle(ShadeButtonStyle(theme: theme, prominent: false))
                    .keyboardShortcut("[", modifiers: .command)
            }
            // Beside the buttons, so it costs the words no room and never scrolls away.
            if let reveal = content.reveal {
                Button {
                    NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: reveal.folder, isDirectory: true)])
                } label: {
                    Label(reveal.label, systemImage: "folder").underline().lineLimit(1).fixedSize()
                }
                .buttonStyle(.plain)
                .font(Typography.labelStrong)
                .foregroundStyle(theme.accent)
            }
            Spacer(minLength: Spacing.snug)
            if let secondary = content.secondary, secondary.action != .forgotPassword {
                Button(secondary.label) {
                    if secondary.action == .removeCopy { confirmRemoval = true }
                    else if case .working(.copying, _) = screen { confirmStop = true }
                    else { send(secondary.action, "") }
                }
                    .buttonStyle(ShadeButtonStyle(theme: theme, prominent: false))
            }
            if let primary = content.primary {
                // On a screen of boxes to tick, the button carries off the ticked ones.
                Button(primary.label) { send(primary.action, typed) }
                    .buttonStyle(ShadeButtonStyle(theme: theme, prominent: true))
                    .disabled(!passwordReady(content.field) || (content.agreement != nil && !agreed))
                    // Return never triggers the erase; that takes a click.
                    .keyboardShortcut(content.agreement == nil ? .defaultAction : nil)
            }
        }
        .frame(minHeight: Layout.controlHeight)
    }
}
