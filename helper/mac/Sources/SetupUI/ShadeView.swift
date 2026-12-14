import SwiftUI

/// The mark, large: an iPhone used as a window with a low sun in it, and a shade that
/// lowers as advanced setup moves along. The same drawing as the website's opening picture:
/// the shade runs edge to edge and everything it is made of stays inside the screen, so no
/// light gets past it. Decorative; the words beside it carry the meaning.
struct ShadeView: View {
    /// 0 is fully up, 1 is fully down.
    var position: Double
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private let rim: CGFloat = 4
    private let bar: CGFloat = 9
    private let cordWidth: CGFloat = 5
    private let cord: CGFloat = 15
    private let ring: CGFloat = 20
    private let ringLine: CGFloat = 4.5
    private let foldEvery: CGFloat = 56

    var body: some View {
        let glass = RoundedRectangle(cornerRadius: Radius.phone - Layout.bezel - rim, style: .continuous)
        ZStack {
            // An edge, so the phone stands out from the wall it hangs on.
            RoundedRectangle(cornerRadius: Radius.phone, style: .continuous).fill(Palette.blueViolet)
            RoundedRectangle(cornerRadius: Radius.phone - rim, style: .continuous).fill(Palette.indigo).padding(rim)
            GeometryReader { proxy in
                let size = proxy.size
                // Fully up still shows a band of fabric; fully down still leaves the ring in view.
                let hardware = bar + cord + ring + Spacing.small
                let drop = max(size.height * 0.07, (size.height - hardware) * position)
                ZStack(alignment: .top) {
                    Palette.butter
                    // The light outside: a low sun and its glow.
                    Circle().fill(Palette.offWhite.opacity(0.35))
                        .frame(width: size.width * 1.36, height: size.width * 1.36)
                        .position(x: size.width / 2, y: size.height * 0.827)
                    Circle().fill(Palette.offWhite.opacity(0.6))
                        .frame(width: size.width * 0.71, height: size.width * 0.71)
                        .position(x: size.width / 2, y: size.height * 0.827)
                    VStack(spacing: 0) {
                        Rectangle().fill(Palette.blueViolet)
                            .frame(height: drop)
                            .overlay(alignment: .bottom) { folds(height: drop) }
                        Rectangle().fill(Palette.indigo).frame(height: bar)
                        Rectangle().fill(Palette.indigo).frame(width: cordWidth, height: cord)
                        Circle().strokeBorder(Palette.indigo, lineWidth: ringLine).frame(width: ring, height: ring).padding(.top, -ringLine / 2)
                    }
                    .frame(maxWidth: .infinity)
                }
            }
            .clipShape(glass)
            .padding(Layout.bezel + rim)
        }
        .frame(width: Layout.phoneWidth, height: Layout.phoneHeight)
        // With Reduce Motion the shade jumps and fades instead of sliding.
        .animation(reduceMotion ? nil : Motion.shade, value: position)
        .accessibilityHidden(true)
    }

    /// The folds of the fabric, counted up from its lower edge so they ride down with it.
    private func folds(height: CGFloat) -> some View {
        VStack(spacing: foldEvery - 1) {
            ForEach(0..<max(0, Int(height / foldEvery)), id: \.self) { _ in
                Rectangle().fill(Palette.indigo.opacity(0.18)).frame(height: 1)
            }
        }
        .padding(.bottom, foldEvery)
        .frame(height: height, alignment: .bottom)
        .clipped()
    }
}

/// The wall beside the words, with the phone on it. Plain: the only light is the light in
/// the window.
struct WallView: View {
    var position: Double
    let theme: Theme

    var body: some View {
        ZStack {
            theme.wall
            ShadeView(position: position)
        }
        .frame(width: Layout.wallWidth)
        .clipped()
        .accessibilityHidden(true)
    }
}
