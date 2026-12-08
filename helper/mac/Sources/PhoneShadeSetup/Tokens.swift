import SwiftUI

/// The brand brief's values, in one place. Views use these names, never raw
/// colours or numbers.
enum Palette {
    /// Primary dark: text on light, backgrounds in dark mode.
    static let indigo = Color(red: 0x36 / 255, green: 0x33 / 255, blue: 0x66 / 255)
    /// The shade fabric: buttons and selected surfaces.
    static let blueViolet = Color(red: 0x5B / 255, green: 0x57 / 255, blue: 0x94 / 255)
    /// The light behind the shade. Never text, never a large background.
    static let butter = Color(red: 0xF5 / 255, green: 0xD9 / 255, blue: 0x8B / 255)
    /// Ground in light mode, text on indigo.
    static let offWhite = Color(red: 0xF6 / 255, green: 0xF1 / 255, blue: 0xE7 / 255)
    /// Dividers and disabled states on off-white.
    static let mist = Color(red: 0xE9 / 255, green: 0xE4 / 255, blue: 0xD8 / 255)
}

/// The two text pairings the brief allows: indigo on off-white, off-white on indigo.
struct Theme {
    let ground: Color
    let text: Color
    let edge: Color
    let buttonFill: Color
    let buttonText: Color

    static func current(_ scheme: ColorScheme) -> Theme {
        scheme == .dark
            ? Theme(ground: Palette.indigo, text: Palette.offWhite, edge: Palette.blueViolet, buttonFill: Palette.butter, buttonText: Palette.indigo)
            : Theme(ground: Palette.offWhite, text: Palette.indigo, edge: Palette.mist, buttonFill: Palette.blueViolet, buttonText: Palette.offWhite)
    }
}

enum Spacing {
    static let small: CGFloat = 8
    static let medium: CGFloat = 16
    static let large: CGFloat = 24
    static let window: CGFloat = 40
}

enum Radius {
    static let control: CGFloat = 10
    static let phone: CGFloat = 22
}

enum Motion {
    /// Only the shade moves: 400 ms, ease in and out.
    static let shade = Animation.easeInOut(duration: 0.4)
    /// Everything else fades: 200 ms.
    static let fade = Animation.easeInOut(duration: 0.2)
}

enum Layout {
    static let windowWidth: CGFloat = 720
    static let windowHeight: CGFloat = 520
    static let phoneWidth: CGFloat = 132
    static let phoneHeight: CGFloat = 264
    static let textWidth: CGFloat = 380
}
