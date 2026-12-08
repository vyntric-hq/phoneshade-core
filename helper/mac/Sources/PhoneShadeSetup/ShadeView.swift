import SwiftUI

/// The mark: an iPhone used as a window, with a shade that lowers as full
/// setup moves along. Decorative; the words beside it carry the meaning.
struct ShadeView: View {
    /// 0 is fully up, 1 is fully down.
    var position: Double
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let inset = Spacing.small
        ZStack(alignment: .top) {
            RoundedRectangle(cornerRadius: Radius.phone, style: .continuous)
                .fill(Palette.offWhite)
            RoundedRectangle(cornerRadius: Radius.phone - inset, style: .continuous)
                .fill(Palette.butter)
                .padding(inset)
            GeometryReader { proxy in
                let height = max(0, (proxy.size.height - inset * 2) * position)
                VStack(spacing: 0) {
                    Rectangle().fill(Palette.blueViolet).frame(height: height)
                    Rectangle().fill(Palette.indigo).frame(height: Spacing.small / 2)
                }
                .clipShape(RoundedRectangle(cornerRadius: Radius.phone - inset, style: .continuous))
                .padding(inset)
            }
            Capsule().fill(Palette.indigo)
                .frame(width: Layout.phoneWidth / 3, height: Spacing.small)
                .padding(.top, inset + Spacing.small / 2)
        }
        .frame(width: Layout.phoneWidth, height: Layout.phoneHeight)
        .overlay(RoundedRectangle(cornerRadius: Radius.phone, style: .continuous).stroke(Palette.mist))
        // With Reduce Motion the shade jumps and fades instead of sliding.
        .animation(reduceMotion ? nil : Motion.shade, value: position)
        .accessibilityHidden(true)
    }
}
