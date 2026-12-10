use super::wire;
use crate::keymap::Keys;
use crate::Input;

const WHEEL_UP: u8 = 8;
const WHEEL_DOWN: u8 = 16;
const WHEEL_LEFT: u8 = 32;
const WHEEL_RIGHT: u8 = 64;
const MAX_NOTCHES: u16 = 32;

#[derive(Default)]
pub(super) struct Inputs {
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
                    if let Some(keysym) = self.keys.event(code, key, *down) {
                        wire::key(out, *down, keysym);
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
            }
        }
    }

    fn wheel(&self, out: &mut Vec<u8>, notches: i16, negative: u8, positive: u8) {
        let button = if notches < 0 { negative } else { positive };
        for _ in 0..notches.unsigned_abs().min(MAX_NOTCHES) {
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
