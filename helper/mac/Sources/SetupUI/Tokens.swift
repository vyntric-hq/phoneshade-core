import SwiftUI

/// The brand brief's values, in one place. Views use these names, never raw
/// colours or numbers.
enum Palette {
    /// Primary dark: text on light, backgrounds in dark mode.
    static let indigo = Color(red: 0x34 / 255, green: 0x2E / 255, blue: 0x79 / 255)
    /// The shade fabric: buttons and selected surfaces.
    static let blueViolet = Color(red: 0x55 / 255, green: 0x4D / 255, blue: 0xA5 / 255)
    /// The light behind the shade. Never text, never a large background.
    static let butter = Color(red: 0xFF / 255, green: 0xDA / 255, blue: 0x72 / 255)
    /// Ground in light mode, text on indigo.
    static let offWhite = Color(red: 0xF6 / 255, green: 0xF1 / 255, blue: 0xE7 / 255)
    /// Dividers and disabled states on off-white.
    static let mist = Color(red: 0xE9 / 255, green: 0xE4 / 255, blue: 0xD8 / 255)
}

/// The two text pairings the brief allows: indigo on off-white, off-white on indigo.
struct Theme {
    let ground: Color
    let text: Color
    /// Hairlines and the tracks of bars.
    let edge: Color
    /// Filled buttons, the progress bar, the tick: the one accent.
    let accent: Color
    let onAccent: Color
    /// The wall the phone hangs on, beside the words.
    let wall: Color
    /// Behind something typed into, and behind a step's number.
    let well: Color

    /// Behind what the person has to accept before going on: the light behind the shade,
    /// let through a little.
    var notice: Color { Palette.butter.opacity(ground == Palette.indigo ? 0.16 : 0.42) }
    /// Text that is good to know but not the point: the same colour, quieter.
    var quiet: Color { text.opacity(0.72) }
    /// The outline of a control that isn't filled.
    var outline: Color { text.opacity(0.28) }

    static func current(_ scheme: ColorScheme) -> Theme {
        scheme == .dark
            ? Theme(
                ground: Palette.indigo, text: Palette.offWhite, edge: Palette.offWhite.opacity(0.16),
                accent: Palette.butter, onAccent: Palette.indigo,
                wall: Palette.blueViolet.opacity(0.45), well: Palette.blueViolet.opacity(0.4)
            )
            : Theme(
                ground: Palette.offWhite, text: Palette.indigo, edge: Palette.mist,
                accent: Palette.blueViolet, onAccent: Palette.offWhite,
                wall: Palette.indigo, well: Palette.mist
            )
    }
}

/// SF Pro, as the brief asks, at sizes a Mac window reads well at. Sentence
/// case everywhere; nothing below 13 points.
enum Typography {
    static let title = Font.system(size: 28, weight: .semibold)
    static let titleTracking: CGFloat = -0.4
    static let body = Font.system(size: 15)
    static let bodyStrong = Font.system(size: 15, weight: .semibold)
    static let note = Font.system(size: 13)
    static let label = Font.system(size: 13, weight: .medium)
    static let labelStrong = Font.system(size: 13, weight: .semibold)
    static let button = Font.system(size: 14, weight: .medium)
    /// Extra space between lines of running text.
    static let bodyLeading: CGFloat = 4
    static let noteLeading: CGFloat = 3
}

enum Spacing {
    static let hair: CGFloat = 4
    static let small: CGFloat = 8
    static let snug: CGFloat = 12
    static let medium: CGFloat = 16
    static let large: CGFloat = 24
    static let column: CGFloat = 44
}

enum Radius {
    static let control: CGFloat = 12
    static let tick: CGFloat = 7
    static let phone: CGFloat = 36
}

enum Motion {
    /// Only the shade moves: 400 ms, ease in and out.
    static let shade = Animation.easeInOut(duration: 0.4)
    /// Everything else fades: 200 ms.
    static let fade = Animation.easeInOut(duration: 0.2)
    /// How long each line of what is going on stays up, in seconds.
    static let doingLine: TimeInterval = 3.5
    /// One turn of the waiting ring.
    static let turn = Animation.linear(duration: 0.9).repeatForever(autoreverses: false)
}

enum Layout {
    static let wallWidth: CGFloat = 280
    static let columnWidth: CGFloat = 660
    static let windowHeight: CGFloat = 700
    /// Room above the words for the window's own buttons.
    static let topInset: CGFloat = 40
    static let bottomInset: CGFloat = 28
    static let trailHeight: CGFloat = 48
    static let phoneWidth: CGFloat = 172
    static let phoneHeight: CGFloat = 352
    static let bezel: CGFloat = 9
    static let controlHeight: CGFloat = 40
    static let barHeight: CGFloat = 6
    static let ring: CGFloat = 20
    static let tick: CGFloat = 22
    static let stepDisc: CGFloat = 24
}
