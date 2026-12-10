use super::wire;
use crate::keymap::{self, Keys};
use crate::{Input, MAX_WHEEL_NOTCHES};

const WHEEL_UP: u8 = 8;
const WHEEL_DOWN: u8 = 16;
const WHEEL_LEFT: u8 = 32;
const WHEEL_RIGHT: u8 = 64;

#[derive(Default)]
pub(super) struct Inputs {
    pub(super) scancodes: bool,
    keys: Keys,
    x: u16,
    y: u16,
    buttons: u8,
}

impl Inputs {
    pub(super) fn encode(&mut self, events: &[Input], out: &mut Vec<u8>) {
        for event in events {
            match event {
                Input::Key { code, key, down } => {
                    let keysym = self.keys.event(code, key, *down);
                    let scancode = self.scancodes.then(|| keymap::scancode(code)).flatten();
                    match (keysym, scancode) {
                        (keysym, Some(keycode)) => {
                            wire::qemu_key(out, *down, keysym.unwrap_or(0), keycode)
                        }
                        (Some(keysym), None) => wire::key(out, *down, keysym),
                        (None, None) => {}
                    }
                }
                Input::Pointer { x, y, buttons } => {
                    (self.x, self.y, self.buttons) = (*x, *y, *buttons);
                    wire::pointer(out, self.buttons, self.x, self.y);
                }
                Input::Wheel { dx, dy } => {
                    self.wheel(out, *dy, WHEEL_UP, WHEEL_DOWN);
                    self.wheel(out, *dx, WHEEL_LEFT, WHEEL_RIGHT);
                }
                Input::Locks { .. } => {}
            }
        }
    }

    fn wheel(&self, out: &mut Vec<u8>, notches: i16, negative: u8, positive: u8) {
        let button = if notches < 0 { negative } else { positive };
        for _ in 0..notches.unsigned_abs().min(MAX_WHEEL_NOTCHES) {
            wire::pointer(out, self.buttons | button, self.x, self.y);
            wire::pointer(out, self.buttons, self.x, self.y);
        }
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

    #[test]
    fn wheel_presses_and_releases_buttons_4_to_7_at_the_pointer() {
        let mut inputs = Inputs::default();
        let mut out = Vec::new();
        inputs.encode(
            &[
                Input::Pointer {
                    x: 5,
                    y: 6,
                    buttons: 1,
                },
                Input::Wheel { dx: 1, dy: -2 },
            ],
            &mut out,
        );
        let at = [0, 5, 0, 6];
        let mut expected = vec![5, 1];
        expected.extend_from_slice(&at);
        for buttons in [1 | 8, 1, 1 | 8, 1, 1 | 64, 1] {
            expected.extend_from_slice(&[5, buttons]);
            expected.extend_from_slice(&at);
        }
        assert_eq!(out, expected);
    }

    #[test]
    fn acked_scancodes_send_qemu_key_events_and_fall_back_to_keysyms() {
        let mut inputs = Inputs {
            scancodes: true,
            ..Inputs::default()
        };
        let mut out = Vec::new();
        inputs.encode(
            &[
                key("KeyQ", "a", true),
                key("BracketLeft", "Dead", true),
                key("", "é", true),
            ],
            &mut out,
        );
        assert_eq!(
            out,
            [
                255, 0, 0, 1, 0, 0, 0, 0x61, 0, 0, 0, 0x10, 255, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0,
                0x1a, 4, 1, 0, 0, 0, 0, 0, 0xe9
            ]
        );
    }

    #[test]
    fn keys_release_what_they_pressed_and_skip_unknown_keys() {
        let mut inputs = Inputs::default();
        let mut out = Vec::new();
        inputs.encode(
            &[
                key("ShiftLeft", "Shift", true),
                key("KeyA", "A", true),
                key("ShiftLeft", "Shift", false),
                key("KeyA", "a", false),
                key("BracketLeft", "Dead", true),
            ],
            &mut out,
        );
        assert_eq!(
            out,
            [
                4, 1, 0, 0, 0, 0, 0xff, 0xe1, 4, 1, 0, 0, 0, 0, 0, 0x41, 4, 0, 0, 0, 0, 0, 0xff,
                0xe1, 4, 0, 0, 0, 0, 0, 0, 0x41
            ]
        );
    }
}
