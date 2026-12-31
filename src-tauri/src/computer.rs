//! Which computer this is, as its maker calls it: "MacBook Pro (16-inch, 2021), M1 Max". For the list of computers of an account, so that
//! somebody with two of them knows which is which. Never the name that its owner gave it: that is often their own.

/// Both in one line, without words that say nothing.
fn put(name: &str, chip: &str) -> String {
    let clean = |s: &str| s.split_whitespace().collect::<Vec<_>>().join(" ");
    let (name, chip) = (clean(name), clean(chip.trim_start_matches("Apple ")));
    let empty = |s: &str| s.is_empty() || ["to be filled by o.e.m.", "system manufacturer", "system product name", "default string", "none"].contains(&s.to_lowercase().as_str());
    let line = match (empty(&name), empty(&chip)) {
        (true, _) => return String::new(),
        (_, true) => name,
        _ => format!("{name}, {chip}"),
    };
    line.chars().take(60).collect()
}

#[cfg(target_os = "macos")]
fn said(program: &str, args: &[&str]) -> String {
    std::process::Command::new(program).args(args).output().map(|o| String::from_utf8_lossy(&o.stdout).into_owned()).unwrap_or_default()
}
/// `"product-name" = <"MacBook Pro (16-inch, 2021)">`
#[cfg(any(target_os = "macos", test))]
fn field<'a>(all: &'a str, name: &str) -> &'a str {
    all.lines().find_map(|l| l.trim().strip_prefix(&format!("\"{name}\" = <\""))).and_then(|r| r.split('"').next()).unwrap_or_default()
}
/// "MacBookPro16,1" is all that an Intel Mac says: "MacBook Pro".
#[cfg(any(target_os = "macos", test))]
fn plain(model: &str) -> String {
    let letters: String = model.trim().chars().take_while(|c| c.is_ascii_alphabetic()).collect();
    match letters.as_str() {
        "MacBookPro" => "MacBook Pro".into(),
        "MacBookAir" => "MacBook Air".into(),
        "Macmini" => "Mac mini".into(),
        "MacPro" => "Mac Pro".into(),
        "iMacPro" => "iMac Pro".into(),
        "" => "Mac".into(),
        other => other.into(),
    }
}
#[cfg(target_os = "macos")]
fn made() -> String {
    let about = said("/usr/sbin/ioreg", &["-rd1", "-n", "product"]);
    let name = field(&about, "product-name");
    if name.is_empty() {
        return put(&plain(&said("/usr/sbin/sysctl", &["-n", "hw.model"])), "Intel");
    }
    put(name, field(&about, "product-soc-name"))
}
#[cfg(target_os = "windows")]
fn made() -> String {
    use std::os::windows::process::CommandExt;
    const NO_WINDOW: u32 = 0x0800_0000;
    let value = |name: &str| {
        let all = std::process::Command::new("reg").args(["query", r"HKLM\HARDWARE\DESCRIPTION\System\BIOS", "/v", name]).creation_flags(NO_WINDOW).output();
        all.ok().and_then(|o| String::from_utf8_lossy(&o.stdout).lines().find_map(|l| l.split_once("REG_SZ").map(|(_, v)| v.trim().to_string()))).unwrap_or_default()
    };
    of_two(&value("SystemManufacturer"), &value("SystemProductName"))
}
#[cfg(target_os = "linux")]
fn made() -> String {
    let value = |name: &str| std::fs::read_to_string(format!("/sys/devices/virtual/dmi/id/{name}")).unwrap_or_default();
    of_two(&value("sys_vendor"), &value("product_name"))
}
/// "ASUSTeK COMPUTER INC." and "Vivobook 14": "ASUS Vivobook 14". The maker is not said twice.
#[cfg(any(target_os = "windows", target_os = "linux", test))]
fn of_two(maker: &str, model: &str) -> String {
    let (maker, model) = (put(maker, ""), put(model, ""));
    let first = maker.split([' ', ',', '.']).next().unwrap_or_default();
    let first = if first.eq_ignore_ascii_case("asustek") { "ASUS" } else { first };
    if model.is_empty() || first.is_empty() || model.to_lowercase().starts_with(&first.to_lowercase()) {
        return if model.is_empty() { maker } else { model };
    }
    put(&format!("{first} {model}"), "")
}

/// Empty: it does not say.
#[tauri::command]
pub async fn computer_model() -> String {
    tauri::async_runtime::spawn_blocking(made).await.unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn as_its_maker_calls_it() {
        let mac = "+-o product  <class IOService>\n      \"product-name\" = <\"MacBook Pro (16-inch, 2021)\">\n      \"product-soc-name\" = <\"Apple M1 Max\">\n";
        assert_eq!(put(field(mac, "product-name"), field(mac, "product-soc-name")), "MacBook Pro (16-inch, 2021), M1 Max");
        assert_eq!((field(mac, "nothing"), plain("MacBookPro16,1\n").as_str(), plain("Mac14,7").as_str(), plain("").as_str()), ("", "MacBook Pro", "Mac", "Mac"));
        assert_eq!(of_two("ASUSTeK COMPUTER INC.", "Vivobook 14  X1404"), "ASUS Vivobook 14 X1404");
        assert_eq!(of_two("HP", "HP Pavilion 15"), "HP Pavilion 15");
        assert_eq!(of_two("System manufacturer", "System Product Name"), "");
        assert_eq!(of_two("LENOVO", "To be filled by O.E.M."), "LENOVO");
        assert_eq!(put(&"x".repeat(90), "").len(), 60);
    }
    #[cfg(target_os = "macos")]
    #[test]
    fn this_mac_says_something() {
        assert!(!made().is_empty());
    }
}
