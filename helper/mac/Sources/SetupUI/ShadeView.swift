import SwiftUI

/// The mark, large: an iPhone used as a window, with a roller shade that
/// lowers as full setup moves along and butter light below it. Decorative;
/// the words beside it carry the meaning.
struct ShadeView: View {
    /// 0 is fully up, 1 is fully down.
    var position: Double
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private let bar: CGFloat = 7
    private let cord: CGFloat = 12
    private let ring: CGFloat = 11

    var body: some View {
        let glass = RoundedRectangle(cornerRadius: Radius.phone - Layout.bezel, style: .continuous)
        ZStack {
            RoundedRectangle(cornerRadius: Radius.phone, style: .continuous).fill(Palette.offWhite)
            ZStack(alignment: .top) {
                Palette.butter
                GeometryReader { proxy in
                    // Fully down still leaves a strip of light, with the pull ring in it.
                    let travel = proxy.size.height - bar - cord - ring - Spacing.small
                    VStack(spacing: 0) {
                        Rectangle().fill(Palette.blueViolet).frame(height: max(0, travel * position))
                        Rectangle().fill(Palette.indigo).frame(height: bar)
                        Rectangle().fill(Palette.indigo).frame(width: 2, height: cord)
                        Circle().strokeBorder(Palette.indigo, lineWidth: 2).frame(width: ring, height: ring)
                    }
                    .frame(maxWidth: .infinity)
                }
                // The roller the shade winds onto.
                Capsule().fill(Palette.indigo)
                    .frame(width: Layout.phoneWidth * 0.3, height: Spacing.small)
                    .padding(.top, Spacing.small)
            }
            .clipShape(glass)
            .padding(Layout.bezel)
        }
        .frame(width: Layout.phoneWidth, height: Layout.phoneHeight)
        // With Reduce Motion the shade jumps and fades instead of sliding.
        .animation(reduceMotion ? nil : Motion.shade, value: position)
        .accessibilityHidden(true)
    }
}

/// The wall beside the words, with the phone on it. The light the phone lets
/// out dims as the shade comes down.
struct WallView: View {
    var position: Double
    let theme: Theme

    var body: some View {
        ZStack {
            theme.wall
            // Flat colour fading to nothing, so it draws the same everywhere.
            RadialGradient(
                colors: [Palette.butter, Palette.butter.opacity(0)],
                center: .center, startRadius: Layout.phoneWidth * 0.3, endRadius: Layout.wallWidth * 0.85
            )
            .opacity(0.05 + 0.2 * (1 - position))
            .animation(Motion.shade, value: position)
            ShadeView(position: position)
        }
        .frame(width: Layout.wallWidth)
        .clipped()
        .accessibilityHidden(true)
    }
}
