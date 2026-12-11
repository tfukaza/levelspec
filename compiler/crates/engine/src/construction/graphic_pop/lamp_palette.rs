use serde_json::{Value, json};
use superspec_types::rng::SeededRng;

const COLORS: [&str; 16] = [
    "ruby",
    "tangerine",
    "gold",
    "lemon",
    "chartreuse",
    "leaf",
    "jade",
    "mint",
    "teal",
    "cyan",
    "azure",
    "indigo",
    "orchid",
    "magenta",
    "fuchsia",
    "peach",
];

/// Run through a shuffled set before repeating a color. The seed keeps a
/// shelf's colors stable when the same room is regenerated or reopened.
pub(super) struct LampPalette {
    order: [&'static str; COLORS.len()],
    next: usize,
    rng: SeededRng,
}

impl LampPalette {
    pub(super) fn new(room: &str, shelf: &str) -> Self {
        Self {
            order: COLORS,
            next: COLORS.len(),
            rng: SeededRng::from_text(&format!("{room}/{shelf}/wax")),
        }
    }

    pub(super) fn next(&mut self) -> Value {
        if self.next == self.order.len() {
            let last = self.order[self.order.len() - 1];
            for index in (1..self.order.len()).rev() {
                self.order.swap(index, self.rng.integer(0, index));
            }
            if self.order[0] == last {
                self.order.swap(0, 1);
            }
            self.next = 0;
        }
        let color = self.order[self.next];
        self.next += 1;
        json!({ "palette": color })
    }
}
