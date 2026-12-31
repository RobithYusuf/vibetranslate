//! The displays by names as people say them: "laptop", "main", "left", "right", "above", "below", and "right 2" for a second one.
//! Which of them a popup is to be on can be chosen with these.
use core_graphics::display::CGDisplay;
type Area = (f64, f64, f64, f64);

/// Where a display stands: "laptop", or as seen from the main one.
fn place_of(main: Area, one: Area, builtin: bool) -> &'static str {
    if builtin {
        return "laptop";
    }
    let (dx, dy) = (one.0 + one.2 / 2.0 - main.0 - main.2 / 2.0, one.1 + one.3 / 2.0 - main.1 - main.3 / 2.0);
    if dx.abs() < 1.0 && dy.abs() < 1.0 {
        return "main";
    }
    // By the way that is longer, measured against the size of the main one.
    match (dx.abs() / main.2.max(1.0) >= dy.abs() / main.3.max(1.0), dx > 0.0, dy > 0.0) {
        (true, true, _) => "right",
        (true, false, _) => "left",
        (false, _, true) => "below",
        (false, _, false) => "above",
    }
}
fn named(places: &[&str]) -> Vec<String> {
    places.iter().enumerate().map(|(i, p)| match places[..i].iter().filter(|e| *e == p).count() { 0 => p.to_string(), n => format!("{p} {}", n + 1) }).collect()
}
/// All of them, the main one first, with where they lie.
pub fn all() -> Vec<(String, Area)> {
    let area = |d: &CGDisplay| {
        let b = d.bounds();
        (b.origin.x, b.origin.y, b.size.width, b.size.height)
    };
    let main = CGDisplay::main();
    let mut all: Vec<CGDisplay> = CGDisplay::active_displays().unwrap_or_default().into_iter().map(CGDisplay::new).collect();
    all.sort_by_key(|d| d.id != main.id);
    let places: Vec<&str> = all.iter().map(|d| place_of(area(&main), area(d), d.is_builtin())).collect();
    named(&places).into_iter().zip(all.iter().map(area)).collect()
}
/// "main" is always there, however it is called.
pub fn called(name: &str) -> Option<Area> {
    let all = all();
    all.iter().find(|d| d.0.eq_ignore_ascii_case(name)).or((name == "main").then(|| all.first()).flatten()).map(|d| d.1)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn they_are_called_as_people_do() {
        let main = (0.0, 0.0, 2560.0, 1440.0);
        assert_eq!(place_of(main, (2560.0, 200.0, 1920.0, 1080.0), false), "right");
        assert_eq!(place_of(main, (-1512.0, 400.0, 1512.0, 982.0), false), "left");
        assert_eq!(place_of(main, (300.0, -1080.0, 1920.0, 1080.0), false), "above");
        assert_eq!(place_of(main, (300.0, 1440.0, 1512.0, 982.0), false), "below");
        assert_eq!(place_of(main, (300.0, 1440.0, 1512.0, 982.0), true), "laptop");
        assert_eq!(place_of(main, main, false), "main");
        assert_eq!(named(&["main", "right", "right", "left"]), ["main", "right", "right 2", "left"]);
    }
}
