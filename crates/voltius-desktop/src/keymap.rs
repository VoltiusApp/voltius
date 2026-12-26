use std::collections::HashMap;

const ISO_LEVEL3_SHIFT: u32 = 0xfe03;
const UNICODE_KEYSYM: u32 = 0x0100_0000;

const BY_CODE: &[(&str, u32)] = &[
    ("ShiftLeft", 0xffe1),
    ("ShiftRight", 0xffe2),
    ("ControlLeft", 0xffe3),
    ("ControlRight", 0xffe4),
    ("AltLeft", 0xffe9),
    ("AltRight", 0xffea),
    ("MetaLeft", 0xffeb),
    ("MetaRight", 0xffec),
    ("OSLeft", 0xffeb),
    ("OSRight", 0xffec),
    ("Numpad0", 0xffb0),
    ("Numpad1", 0xffb1),
    ("Numpad2", 0xffb2),
    ("Numpad3", 0xffb3),
    ("Numpad4", 0xffb4),
    ("Numpad5", 0xffb5),
    ("Numpad6", 0xffb6),
    ("Numpad7", 0xffb7),
    ("Numpad8", 0xffb8),
    ("Numpad9", 0xffb9),
    ("NumpadMultiply", 0xffaa),
    ("NumpadAdd", 0xffab),
    ("NumpadComma", 0xffac),
    ("NumpadSubtract", 0xffad),
    ("NumpadDecimal", 0xffae),
    ("NumpadDivide", 0xffaf),
    ("NumpadEqual", 0xffbd),
    ("NumpadEnter", 0xff8d),
];

const NAMED: &[(&str, u32)] = &[
    ("Backspace", 0xff08),
    ("Tab", 0xff09),
    ("Enter", 0xff0d),
    ("Pause", 0xff13),
    ("ScrollLock", 0xff14),
    ("Escape", 0xff1b),
    ("Home", 0xff50),
    ("ArrowLeft", 0xff51),
    ("ArrowUp", 0xff52),
    ("ArrowRight", 0xff53),
    ("ArrowDown", 0xff54),
    ("PageUp", 0xff55),
    ("PageDown", 0xff56),
    ("End", 0xff57),
    ("PrintScreen", 0xff61),
    ("Insert", 0xff63),
    ("ContextMenu", 0xff67),
    ("NumLock", 0xff7f),
    ("Shift", 0xffe1),
    ("Control", 0xffe3),
    ("CapsLock", 0xffe5),
    ("Alt", 0xffe9),
    ("Meta", 0xffeb),
    ("OS", 0xffeb),
    ("Delete", 0xffff),
    ("Space", 0x20),
];

const XT_SCANCODES: &[(&str, u32)] = &[
    ("Escape", 0x01),
    ("Digit1", 0x02),
    ("Digit2", 0x03),
    ("Digit3", 0x04),
    ("Digit4", 0x05),
    ("Digit5", 0x06),
    ("Digit6", 0x07),
    ("Digit7", 0x08),
    ("Digit8", 0x09),
    ("Digit9", 0x0a),
    ("Digit0", 0x0b),
    ("Minus", 0x0c),
    ("Equal", 0x0d),
    ("Backspace", 0x0e),
    ("Tab", 0x0f),
    ("KeyQ", 0x10),
    ("KeyW", 0x11),
    ("KeyE", 0x12),
    ("KeyR", 0x13),
    ("KeyT", 0x14),
    ("KeyY", 0x15),
    ("KeyU", 0x16),
    ("KeyI", 0x17),
    ("KeyO", 0x18),
    ("KeyP", 0x19),
    ("BracketLeft", 0x1a),
    ("BracketRight", 0x1b),
    ("Enter", 0x1c),
    ("ControlLeft", 0x1d),
    ("KeyA", 0x1e),
    ("KeyS", 0x1f),
    ("KeyD", 0x20),
    ("KeyF", 0x21),
    ("KeyG", 0x22),
    ("KeyH", 0x23),
    ("KeyJ", 0x24),
    ("KeyK", 0x25),
    ("KeyL", 0x26),
    ("Semicolon", 0x27),
    ("Quote", 0x28),
    ("Backquote", 0x29),
    ("ShiftLeft", 0x2a),
    ("Backslash", 0x2b),
    ("KeyZ", 0x2c),
    ("KeyX", 0x2d),
    ("KeyC", 0x2e),
    ("KeyV", 0x2f),
    ("KeyB", 0x30),
    ("KeyN", 0x31),
    ("KeyM", 0x32),
    ("Comma", 0x33),
    ("Period", 0x34),
    ("Slash", 0x35),
    ("ShiftRight", 0x36),
    ("NumpadMultiply", 0x37),
    ("AltLeft", 0x38),
    ("Space", 0x39),
    ("CapsLock", 0x3a),
    ("F1", 0x3b),
    ("F2", 0x3c),
    ("F3", 0x3d),
    ("F4", 0x3e),
    ("F5", 0x3f),
    ("F6", 0x40),
    ("F7", 0x41),
    ("F8", 0x42),
    ("F9", 0x43),
    ("F10", 0x44),
    ("NumLock", 0x45),
    ("ScrollLock", 0x46),
    ("Numpad7", 0x47),
    ("Numpad8", 0x48),
    ("Numpad9", 0x49),
    ("NumpadSubtract", 0x4a),
    ("Numpad4", 0x4b),
    ("Numpad5", 0x4c),
    ("Numpad6", 0x4d),
    ("NumpadAdd", 0x4e),
    ("Numpad1", 0x4f),
    ("Numpad2", 0x50),
    ("Numpad3", 0x51),
    ("Numpad0", 0x52),
    ("NumpadDecimal", 0x53),
    ("IntlBackslash", 0x56),
    ("F11", 0x57),
    ("F12", 0x58),
    ("NumpadEqual", 0x59),
    ("IntlRo", 0x73),
    ("Convert", 0x79),
    ("NonConvert", 0x7b),
    ("IntlYen", 0x7d),
    ("NumpadComma", 0x7e),
    ("MediaTrackPrevious", 0xe010),
    ("MediaTrackNext", 0xe019),
    ("NumpadEnter", 0xe01c),
    ("ControlRight", 0xe01d),
    ("AudioVolumeMute", 0xe020),
    ("MediaPlayPause", 0xe022),
    ("MediaStop", 0xe024),
    ("AudioVolumeDown", 0xe02e),
    ("AudioVolumeUp", 0xe030),
    ("NumpadDivide", 0xe035),
    ("PrintScreen", 0xe037),
    ("AltRight", 0xe038),
    ("Pause", 0xe046),
    ("Home", 0xe047),
    ("ArrowUp", 0xe048),
    ("PageUp", 0xe049),
    ("ArrowLeft", 0xe04b),
    ("ArrowRight", 0xe04d),
    ("End", 0xe04f),
    ("ArrowDown", 0xe050),
    ("PageDown", 0xe051),
    ("Insert", 0xe052),
    ("Delete", 0xe053),
    ("MetaLeft", 0xe05b),
    ("MetaRight", 0xe05c),
    ("OSLeft", 0xe05b),
    ("OSRight", 0xe05c),
    ("ContextMenu", 0xe05d),
    ("Power", 0xe05e),
];

pub(crate) fn xt(code: &str) -> Option<(u8, bool)> {
    let xt = lookup(XT_SCANCODES, code)?;
    Some(((xt & 0xff) as u8, xt >> 8 == 0xe0))
}

pub(crate) fn scancode(code: &str) -> Option<u32> {
    let (low, extended) = xt(code)?;
    Some(u32::from(low) | if extended { 0x80 } else { 0 })
}

pub(crate) fn keysym(code: &str, key: &str) -> Option<u32> {
    (key == "AltGraph")
        .then_some(ISO_LEVEL3_SHIFT)
        .or_else(|| lookup(BY_CODE, code))
        .or_else(|| named(key))
        .or_else(|| printable(key))
        .or_else(|| named(code))
        .or_else(|| typed(code))
}

fn lookup(table: &[(&str, u32)], name: &str) -> Option<u32> {
    table.iter().find(|(n, _)| *n == name).map(|(_, sym)| *sym)
}

fn named(name: &str) -> Option<u32> {
    lookup(NAMED, name).or_else(|| function_key(name))
}

fn function_key(name: &str) -> Option<u32> {
    let n = name.strip_prefix('F')?.parse::<u32>().ok()?;
    (1..=24).contains(&n).then(|| 0xffbd + n)
}

fn printable(key: &str) -> Option<u32> {
    let mut chars = key.chars();
    let c = u32::from(chars.next()?);
    if chars.next().is_some() || c < 0x20 {
        return None;
    }
    Some(if c <= 0xff { c } else { UNICODE_KEYSYM + c })
}

fn typed(code: &str) -> Option<u32> {
    let rest = code
        .strip_prefix("Key")
        .or_else(|| code.strip_prefix("Digit"))?;
    let mut chars = rest.chars();
    let c = chars.next()?.to_ascii_lowercase();
    (chars.next().is_none() && c.is_ascii_alphanumeric()).then_some(u32::from(c))
}

#[derive(Default)]
pub(crate) struct Keys {
    held: HashMap<String, u32>,
}

impl Keys {
    pub(crate) fn event(&mut self, code: &str, key: &str, down: bool) -> Option<u32> {
        let id = if code.is_empty() { key } else { code };
        if !down {
            return self.held.remove(id).or_else(|| keysym(code, key));
        }
        let sym = self.held.get(id).copied().or_else(|| keysym(code, key))?;
        self.held.insert(id.to_owned(), sym);
        Some(sym)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn printable_keys_map_to_latin1_or_unicode_keysyms() {
        assert_eq!(keysym("KeyA", "a"), Some(0x61));
        assert_eq!(keysym("KeyA", "A"), Some(0x41));
        assert_eq!(keysym("Digit1", "!"), Some(0x21));
        assert_eq!(keysym("Space", " "), Some(0x20));
        assert_eq!(keysym("Digit2", "é"), Some(0xe9));
        assert_eq!(keysym("KeyE", "€"), Some(0x0100_20ac));
    }

    #[test]
    fn named_keys() {
        assert_eq!(keysym("Enter", "Enter"), Some(0xff0d));
        assert_eq!(keysym("Backspace", "Backspace"), Some(0xff08));
        assert_eq!(keysym("Tab", "Tab"), Some(0xff09));
        assert_eq!(keysym("Escape", "Escape"), Some(0xff1b));
        assert_eq!(keysym("ArrowUp", "ArrowUp"), Some(0xff52));
        assert_eq!(keysym("PageDown", "PageDown"), Some(0xff56));
        assert_eq!(keysym("Delete", "Delete"), Some(0xffff));
        assert_eq!(keysym("ContextMenu", "ContextMenu"), Some(0xff67));
        assert_eq!(keysym("CapsLock", "CapsLock"), Some(0xffe5));
        assert_eq!(keysym("F1", "F1"), Some(0xffbe));
        assert_eq!(keysym("F12", "F12"), Some(0xffc9));
        assert_eq!(keysym("F24", "F24"), Some(0xffd5));
        assert_eq!(keysym("KeyF", "F"), Some(0x46));
    }

    #[test]
    fn modifiers_and_numpad_follow_the_physical_key() {
        assert_eq!(keysym("ShiftLeft", "Shift"), Some(0xffe1));
        assert_eq!(keysym("ShiftRight", "Shift"), Some(0xffe2));
        assert_eq!(keysym("ControlRight", "Control"), Some(0xffe4));
        assert_eq!(keysym("AltLeft", "Alt"), Some(0xffe9));
        assert_eq!(keysym("AltRight", "Alt"), Some(0xffea));
        assert_eq!(keysym("AltRight", "AltGraph"), Some(0xfe03));
        assert_eq!(keysym("MetaLeft", "Meta"), Some(0xffeb));
        assert_eq!(keysym("Numpad7", "Home"), Some(0xffb7));
        assert_eq!(keysym("Numpad7", "7"), Some(0xffb7));
        assert_eq!(keysym("NumpadEnter", "Enter"), Some(0xff8d));
        assert_eq!(keysym("NumpadDecimal", "."), Some(0xffae));
    }

    #[test]
    fn falls_back_to_the_code_when_the_key_is_unusable() {
        assert_eq!(keysym("KeyQ", "Dead"), Some(0x71));
        assert_eq!(keysym("Digit5", "Unidentified"), Some(0x35));
        assert_eq!(keysym("Enter", "Unidentified"), Some(0xff0d));
        assert_eq!(keysym("BracketLeft", "Dead"), None);
    }

    #[test]
    fn scancodes_follow_the_physical_key_with_e0_keys_in_the_high_half() {
        assert_eq!(scancode("Escape"), Some(0x01));
        assert_eq!(scancode("KeyA"), Some(0x1e));
        assert_eq!(scancode("KeyQ"), Some(0x10));
        assert_eq!(scancode("Digit0"), Some(0x0b));
        assert_eq!(scancode("Space"), Some(0x39));
        assert_eq!(scancode("F12"), Some(0x58));
        assert_eq!(scancode("IntlBackslash"), Some(0x56));
        assert_eq!(scancode("ArrowUp"), Some(0xc8));
        assert_eq!(scancode("Delete"), Some(0xd3));
        assert_eq!(scancode("ControlRight"), Some(0x9d));
        assert_eq!(scancode("AltRight"), Some(0xb8));
        assert_eq!(scancode("MetaLeft"), Some(0xdb));
        assert_eq!(scancode("NumpadEnter"), Some(0x9c));
        assert_eq!(scancode(""), None);
        assert_eq!(scancode("Unidentified"), None);
    }

    #[test]
    fn xt_codes_split_the_e0_prefix_into_an_extended_flag() {
        assert_eq!(xt("KeyA"), Some((0x1e, false)));
        assert_eq!(xt("Enter"), Some((0x1c, false)));
        assert_eq!(xt("NumpadEnter"), Some((0x1c, true)));
        assert_eq!(xt("ControlLeft"), Some((0x1d, false)));
        assert_eq!(xt("ControlRight"), Some((0x1d, true)));
        assert_eq!(xt("Delete"), Some((0x53, true)));
        assert_eq!(xt("NumpadDecimal"), Some((0x53, false)));
        assert_eq!(xt("MetaLeft"), Some((0x5b, true)));
        assert_eq!(xt("ArrowLeft"), Some((0x4b, true)));
        assert_eq!(xt("IntlYen"), Some((0x7d, false)));
        assert_eq!(xt("Unidentified"), None);
    }

    #[test]
    fn release_sends_the_keysym_of_the_press() {
        let mut keys = Keys::default();
        assert_eq!(keys.event("KeyA", "a", true), Some(0x61));
        assert_eq!(keys.event("KeyA", "A", true), Some(0x61));
        assert_eq!(keys.event("KeyA", "A", false), Some(0x61));
        assert_eq!(keys.event("KeyA", "A", false), Some(0x41));
    }

    #[test]
    fn keys_without_a_code_are_tracked_by_key() {
        let mut keys = Keys::default();
        assert_eq!(keys.event("", "é", true), Some(0xe9));
        assert_eq!(keys.event("", "é", false), Some(0xe9));
        assert_eq!(keys.event("BracketLeft", "Dead", true), None);
    }
}
