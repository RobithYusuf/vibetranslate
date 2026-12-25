//! Whether something large may be downloaded without asking: not over a phone, and not when the user
//! told the system to spare this connection. In doubt it is not.

#[tauri::command]
pub async fn internet_is_free() -> bool {
    tauri::async_runtime::spawn_blocking(|| imp::free().unwrap_or(false)).await.unwrap_or(false)
}

#[cfg(target_os = "macos")]
mod imp {
    use cocoa::base::{id, nil};
    use objc::{msg_send, sel, sel_impl};
    use std::sync::mpsc;
    use std::time::Duration;

    #[link(name = "Network", kind = "framework")]
    extern "C" {
        fn nw_path_monitor_create() -> id;
        fn nw_path_monitor_set_queue(monitor: id, queue: id);
        fn nw_path_monitor_set_update_handler(monitor: id, handler: *const std::ffi::c_void); // a block
        fn nw_path_monitor_start(monitor: id);
        fn nw_path_monitor_cancel(monitor: id);
        fn nw_path_is_expensive(path: id) -> bool;
        fn nw_path_is_constrained(path: id) -> bool;
        fn dispatch_get_global_queue(which: isize, flags: usize) -> id;
    }

    pub fn free() -> Option<bool> {
        let (tx, rx) = mpsc::channel();
        let told = block::ConcreteBlock::new(move |path: id| {
            let _ = tx.send(unsafe { !nw_path_is_expensive(path) && !nw_path_is_constrained(path) });
        })
        .copy();
        unsafe {
            let monitor = nw_path_monitor_create();
            if monitor == nil {
                return None;
            }
            nw_path_monitor_set_queue(monitor, dispatch_get_global_queue(0, 0));
            nw_path_monitor_set_update_handler(monitor, &*told as *const block::Block<(id,), ()> as *const _);
            nw_path_monitor_start(monitor);
            let free = rx.recv_timeout(Duration::from_secs(2)).ok();
            nw_path_monitor_cancel(monitor);
            let _: () = msg_send![monitor, release];
            free
        }
    }

    #[cfg(test)]
    mod tests {
        #[test]
        fn the_system_answers() {
            assert!(super::free().is_some());
        }
    }
}

#[cfg(target_os = "windows")]
mod imp {
    use windows::Networking::Connectivity::{NetworkCostType, NetworkInformation};

    pub fn free() -> Option<bool> {
        let cost = NetworkInformation::GetInternetConnectionProfile().ok()?.GetConnectionCost().ok()?;
        let kind = cost.NetworkCostType().ok()?;
        Some(kind != NetworkCostType::Fixed && kind != NetworkCostType::Variable && !cost.Roaming().unwrap_or(false))
    }
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
mod imp {
    pub fn free() -> Option<bool> {
        None
    }
}
