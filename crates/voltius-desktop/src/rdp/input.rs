use crate::keymap;
use crate::{Input, MAX_WHEEL_NOTCHES};
use ironrdp_pdu::input::mouse::PointerFlags;
use ironrdp_pdu::input::scan_code::KeyboardFlags;
use ironrdp_pdu::input::sync::SyncToggleFlags;
use ironrdp_pdu::input::unicode::KeyboardFlags as UnicodeFlags;
use ironrdp_pdu::input::{InputEvent, MousePdu, ScanCodePdu, SyncPdu, UnicodePdu};
use std::collections::HashMap;

const WHEEL_DELTA: i16 = 120;
const BUTTONS: [(u8, PointerFlags); 3] = [
    (1, PointerFlags::LEFT_BUTTON),
    (2, PointerFlags::MIDDLE_BUTTON_OR_WHEEL),
    (4, PointerFlags::RIGHT_BUTTON),
];

#[derive(Debug, Clone, PartialEq, Eq)]
enum Key {
    Pause,
    Scancode(u8, bool),
    Unicode(Vec<u16>),
}

impl Key {
    fn resolve(code: &str, key: &str) -> Option<Self> {
        if code == "Pause" {
            return Some(Self::Pause);
        }
        if let Some((code, extended)) = keymap::xt(code) {
            return Some(Self::Scancode(code, extended));
        }
        let mut chars = key.chars();
        let c = chars.next()?;
        (chars.next().is_none() && !c.is_control())
            .then(|| Self::Unicode(c.encode_utf16(&mut [0; 2]).to_vec()))
    }

    fn events(&self, down: bool, out: &mut Vec<InputEvent>) {
        let state = if down {
            KeyboardFlags::DOWN
        } else {
            KeyboardFlags::RELEASE
        };
        let scancode = |flags, key_code| InputEvent::ScanCode(ScanCodePdu { flags, key_code });
        match self {
            // RDP sends Pause as E1 1D 45, not the E0 46 of Ctrl+Break.
            Self::Pause => out.extend([
                scancode(state | KeyboardFlags::EXTENDED_1, 0x1d),
                scancode(state, 0x45),
            ]),
            Self::Scancode(code, extended) => {
                let mut flags = state;
                flags.set(KeyboardFlags::EXTENDED, *extended);
                out.push(scancode(flags, u16::from(*code)));
            }
            Self::Unicode(units) => {
                let flags = if down {
                    UnicodeFlags::empty()
                } else {
                    UnicodeFlags::RELEASE
                };
                out.extend(units.iter().map(|&unicode_code| {
                    InputEvent::Unicode(UnicodePdu {
                        flags,
                        unicode_code,
                    })
                }));
            }
        }
    }
}

#[derive(Default)]
pub(super) struct Inputs {
    held: HashMap<String, Key>,
    x: u16,
    y: u16,
    buttons: u8,
}

impl Inputs {
    pub(super) fn encode(&mut self, events: &[Input]) -> Vec<InputEvent> {
        let mut out = Vec::new();
        for event in events {
            match event {
                Input::Key { code, key, down } => self.key(code, key, *down, &mut out),
                Input::Pointer { x, y, buttons } => self.pointer(*x, *y, *buttons, &mut out),
                Input::Wheel { dx, dy } => {
                    self.wheel(dy.saturating_neg(), PointerFlags::VERTICAL_WHEEL, &mut out);
                    self.wheel(*dx, PointerFlags::HORIZONTAL_WHEEL, &mut out);
                }
                Input::Locks { caps, num, scroll } => {
                    let mut flags = SyncToggleFlags::empty();
                    flags.set(SyncToggleFlags::CAPS_LOCK, *caps);
                    flags.set(SyncToggleFlags::NUM_LOCK, *num);
                    flags.set(SyncToggleFlags::SCROLL_LOCK, *scroll);
                    out.push(InputEvent::Sync(SyncPdu { flags }));
                }
            }
        }
        out
    }

    pub(super) fn encode_injected(&mut self, events: &[Input]) -> Vec<InputEvent> {
        let user_holds = |event: &Input| matches!(event, Input::Key { code, .. } if self.held.contains_key(code.as_str()));
        let own: Vec<Input> = events.iter().filter(|e| !user_holds(e)).cloned().collect();
        self.encode(&own)
    }

    fn key(&mut self, code: &str, key: &str, down: bool, out: &mut Vec<InputEvent>) {
        let id = if code.is_empty() { key } else { code };
        let resolved = if down {
            self.held.get(id).cloned()
        } else {
            self.held.remove(id)
        }
        .or_else(|| Key::resolve(code, key));
        let Some(resolved) = resolved else { return };
        resolved.events(down, out);
        if down {
            self.held.insert(id.to_owned(), resolved);
        }
    }

    fn pointer(&mut self, x: u16, y: u16, buttons: u8, out: &mut Vec<InputEvent>) {
        let changed = buttons ^ self.buttons;
        if (x, y) != (self.x, self.y) || changed == 0 {
            out.push(self.mouse(PointerFlags::MOVE, 0, x, y));
        }
        for (bit, flag) in BUTTONS.into_iter().filter(|(bit, _)| changed & bit != 0) {
            let mut flags = flag;
            flags.set(PointerFlags::DOWN, buttons & bit != 0);
            out.push(self.mouse(flags, 0, x, y));
        }
        (self.x, self.y, self.buttons) = (x, y, buttons);
    }

    fn wheel(&self, notches: i16, axis: PointerFlags, out: &mut Vec<InputEvent>) {
        let rotation = if notches < 0 {
            -WHEEL_DELTA
        } else {
            WHEEL_DELTA
        };
        for _ in 0..notches.unsigned_abs().min(MAX_WHEEL_NOTCHES) {
            out.push(self.mouse(axis, rotation, self.x, self.y));
        }
    }

    fn mouse(&self, flags: PointerFlags, rotation: i16, x: u16, y: u16) -> InputEvent {
        InputEvent::Mouse(MousePdu {
            flags,
            number_of_wheel_rotation_units: rotation,
            x_position: x,
            y_position: y,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn key(code: &str, key: &str, down: bool) -> Input {
        Input::Key {
            code: code.to_owned(),
            key: key.to_owned(),
            down,
        }
    }

    fn scancode(flags: KeyboardFlags, key_code: u16) -> InputEvent {
        InputEvent::ScanCode(ScanCodePdu { flags, key_code })
    }

    fn unicode(flags: UnicodeFlags, unicode_code: u16) -> InputEvent {
        InputEvent::Unicode(UnicodePdu {
            flags,
            unicode_code,
        })
    }

    fn mouse(flags: PointerFlags, rotation: i16, x: u16, y: u16) -> InputEvent {
        InputEvent::Mouse(MousePdu {
            flags,
            number_of_wheel_rotation_units: rotation,
            x_position: x,
            y_position: y,
        })
    }

    #[test]
    fn keys_send_xt_scancodes_with_the_extended_flag_for_e0_keys() {
        let events = Inputs::default().encode(&[
            key("KeyQ", "a", true),
            key("KeyQ", "a", false),
            key("ControlRight", "Control", true),
            key("Delete", "Delete", false),
        ]);
        assert_eq!(
            events,
            [
                scancode(KeyboardFlags::DOWN, 0x10),
                scancode(KeyboardFlags::RELEASE, 0x10),
                scancode(KeyboardFlags::DOWN | KeyboardFlags::EXTENDED, 0x1d),
                scancode(KeyboardFlags::RELEASE | KeyboardFlags::EXTENDED, 0x53),
            ]
        );
    }

    #[test]
    fn pause_sends_the_e1_sequence_instead_of_ctrl_break() {
        let events =
            Inputs::default().encode(&[key("Pause", "Pause", true), key("Pause", "Pause", false)]);
        assert_eq!(
            events,
            [
                scancode(KeyboardFlags::DOWN | KeyboardFlags::EXTENDED_1, 0x1d),
                scancode(KeyboardFlags::DOWN, 0x45),
                scancode(KeyboardFlags::RELEASE | KeyboardFlags::EXTENDED_1, 0x1d),
                scancode(KeyboardFlags::RELEASE, 0x45),
            ]
        );
    }

    #[test]
    fn keys_without_a_scancode_fall_back_to_unicode_and_unusable_keys_send_nothing() {
        let events = Inputs::default().encode(&[
            key("", "é", true),
            key("", "é", false),
            key("", "😀", true),
            key("", "Dead", true),
            key("Lang1", "HangulMode", true),
            key("", "\u{8}", true),
        ]);
        assert_eq!(
            events,
            [
                unicode(UnicodeFlags::empty(), 0xe9),
                unicode(UnicodeFlags::RELEASE, 0xe9),
                unicode(UnicodeFlags::empty(), 0xd83d),
                unicode(UnicodeFlags::empty(), 0xde00),
            ]
        );
    }

    #[test]
    fn repeats_send_one_press_each_and_the_release_matches_the_first_press() {
        let mut inputs = Inputs::default();
        let events = inputs.encode(&[
            key("", "a", true),
            key("", "a", true),
            key("", "a", false),
            key("", "a", false),
        ]);
        let a = |flags| unicode(flags, u16::from(b'a'));
        assert_eq!(
            events,
            [
                a(UnicodeFlags::empty()),
                a(UnicodeFlags::empty()),
                a(UnicodeFlags::RELEASE),
                a(UnicodeFlags::RELEASE),
            ]
        );
        assert!(inputs.held.is_empty());
    }

    #[test]
    fn lock_state_becomes_one_synchronize_event() {
        let events = Inputs::default().encode(&[
            Input::Locks {
                caps: true,
                num: true,
                scroll: false,
            },
            Input::Locks {
                caps: false,
                num: false,
                scroll: true,
            },
        ]);
        assert_eq!(
            events,
            [
                InputEvent::Sync(SyncPdu {
                    flags: SyncToggleFlags::CAPS_LOCK | SyncToggleFlags::NUM_LOCK
                }),
                InputEvent::Sync(SyncPdu {
                    flags: SyncToggleFlags::SCROLL_LOCK
                }),
            ]
        );
    }

    #[test]
    fn pointer_moves_and_button_transitions_become_mouse_events() {
        let mut inputs = Inputs::default();
        let events = inputs.encode(&[
            Input::Pointer {
                x: 5,
                y: 6,
                buttons: 0,
            },
            Input::Pointer {
                x: 5,
                y: 6,
                buttons: 1 | 4,
            },
            Input::Pointer {
                x: 7,
                y: 6,
                buttons: 4,
            },
        ]);
        assert_eq!(
            events,
            [
                mouse(PointerFlags::MOVE, 0, 5, 6),
                mouse(PointerFlags::LEFT_BUTTON | PointerFlags::DOWN, 0, 5, 6),
                mouse(PointerFlags::RIGHT_BUTTON | PointerFlags::DOWN, 0, 5, 6),
                mouse(PointerFlags::MOVE, 0, 7, 6),
                mouse(PointerFlags::LEFT_BUTTON, 0, 7, 6),
            ]
        );
    }

    #[test]
    fn wheel_notches_scroll_at_the_pointer_with_up_and_right_positive() {
        let mut inputs = Inputs::default();
        inputs.encode(&[Input::Pointer {
            x: 3,
            y: 4,
            buttons: 0,
        }]);
        let events = inputs.encode(&[Input::Wheel { dx: 1, dy: 2 }]);
        let vertical = mouse(PointerFlags::VERTICAL_WHEEL, -120, 3, 4);
        assert_eq!(
            events,
            [
                vertical.clone(),
                vertical,
                mouse(PointerFlags::HORIZONTAL_WHEEL, 120, 3, 4),
            ]
        );
        let many = inputs.encode(&[Input::Wheel { dx: 0, dy: -100 }]);
        assert_eq!(many.len(), usize::from(MAX_WHEEL_NOTCHES));
    }

    #[test]
    fn an_injected_paste_leaves_a_ctrl_the_user_holds_pressed() {
        let mut inputs = Inputs::default();
        inputs.encode(&[key("ControlLeft", "Control", true)]);
        let paste = [
            key("ControlLeft", "Control", true),
            key("KeyV", "v", true),
            key("KeyV", "v", false),
            key("ControlLeft", "Control", false),
        ];
        assert_eq!(
            inputs.encode_injected(&paste),
            [
                scancode(KeyboardFlags::DOWN, 0x2f),
                scancode(KeyboardFlags::RELEASE, 0x2f),
            ]
        );
        assert!(inputs.held.contains_key("ControlLeft"));
        let released = inputs.encode(&[key("ControlLeft", "Control", false)]);
        assert_eq!(released, [scancode(KeyboardFlags::RELEASE, 0x1d)]);
        assert_eq!(inputs.encode_injected(&paste).len(), 4);
        assert!(inputs.held.is_empty());
    }
}
