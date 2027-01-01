#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
// A function that can only call itself spins or overflows forever (1.0.89 shipped one): fail the build.
#![deny(unconditional_recursion)]

#[macro_use]
mod dlog;
mod secrets;
mod commands;
mod companion;
mod computer;
mod companion_file;
#[cfg(target_os = "macos")]
mod displays;
mod keyboard;
mod terminal;
#[cfg(target_os = "windows")]
mod own_windows;
mod tray;
mod plugins;
mod mouse_hook;
#[cfg(target_os = "macos")]
mod mac_keys;
#[cfg(target_os = "macos")]
mod mac_panel;
#[cfg(target_os = "macos")]
mod mac_pointer;
#[cfg(target_os = "macos")]
mod popup_keys;
#[cfg(target_os = "macos")]
mod origin;
#[cfg(any(target_os = "macos", target_os = "windows"))]
mod handover;
mod stt;
mod stt_stream;
mod live_small;
mod which_language;
mod mascot;
#[cfg(target_os = "macos")]
mod quiet_mic;
mod speech_worker;
mod mic_level;
mod native_audio;
mod computer_sound;
mod counts;
mod subtitles;
mod film_text;
mod film_lines;
mod internet;
mod fall;
mod overlay;
mod files;
mod dub;
mod say;
mod strain;
mod weight;
mod mt;
mod diag;
mod flac;
mod history;
mod settings_file;
mod sound;
mod sound_off;
mod ocr;
mod brain;
mod packaged;
mod pause;
mod quiet_apps;
#[cfg(target_os = "windows")]
mod priority;

use tauri_plugin_autostart::MacosLauncher;
use plugins::mac_rounded_corners;

fn main() {
    // The app's own executable doubles as the live-dictation model's worker process
    // (speech_worker.rs). Checked before anything else: the worker must not start Tauri.
    if std::env::args().nth(1).as_deref() == Some(speech_worker::WORKER_ARG) {
        speech_worker::run();
    }
    // … and as the one who gives the sound back when the app dies while it is off.
    if std::env::args().nth(1).as_deref() == Some(sound_off::GUARD_ARG) {
        sound_off::guard(std::env::args_os().nth(2).unwrap_or_default().into());
    }
    // … and as the one who asks macOS afresh whether the screen may be seen.
    if std::env::args().nth(1).as_deref() == Some(ocr::SEES_ARG) {
        ocr::says_whether();
    }
    packaged::keep_inside();
    let builder = tauri::Builder::default();
    // Opening the app again shows the one that runs (macOS does this by itself). A second copy
    // meant two tray icons, shortcuts that only one of them got, and mouse shortcuts firing
    // twice. Has to be the first plugin.
    #[cfg(not(target_os = "macos"))]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
        if !args.iter().any(|a| a == "--minimized") {
            commands::reveal_settings(app);
        }
    }));
    // The Store brings the new versions of its package: there our updater is not even loaded.
    let builder = if packaged::is_packaged() { builder } else { builder.plugin(tauri_plugin_updater::Builder::new().build()) };
    builder
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_store::Builder::default().build())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_autostart::init(
            MacosLauncher::LaunchAgent,
            Some(vec!["--minimized"]),
        ))
        .register_asynchronous_uri_scheme_protocol(companion::SCHEME, |ctx, request, done| companion::serve(ctx.app_handle().clone(), request, done))
        .setup(|app| {
            use tauri::Manager;
            if let Ok(dir) = app.path().app_log_dir() {
                diag::init(dir);
            }
            diag::log("app", &format!("start v{}{}", app.package_info().version, if packaged::is_packaged() { " (package)" } else { "" }));
            if let Ok(dir) = app.path().app_data_dir() {
                settings_file::keep_safe(&dir);
                sound_off::init(dir, native_audio::dictating);
            }
            tray::SUBTITLES.store(subtitles::subtitles_supported(), std::sync::atomic::Ordering::Relaxed);
            tray::setup_tray(app)?;
            #[cfg(target_os = "macos")]
            mac_keys::init(app.handle());
            // Start background app tracker
            keyboard::start_app_tracker();
            // Start the global mouse-button hook (macOS): lets an extra mouse button (back/
            // forward/middle) trigger a shortcut system-wide. Inactive if Accessibility isn't
            // granted yet; the frontend can retry via restart_mouse_hook.
            mouse_hook::start(app.handle().clone());
            // The voice overlay is built on the first dictation and closed again after a few
            // idle minutes (commands::prepare_recording_window), not kept from startup.
            commands::start_overlay_reaper(app.handle().clone());
            weight::note_now_and_then();
            counts::init(app.handle());
            // A screenshot left from a popup open when the app last quit.
            ocr::clear_preview(app.handle());
            #[cfg(target_os = "macos")]
            commands::watch_app_hide(&app.handle());
            #[cfg(target_os = "windows")]
            priority::init(app.handle());
            // Shortcuts (saved from the last run) and the page that runs them, built on demand.
            brain::init(app.handle());
            mascot::init(app.handle());
            #[cfg(debug_assertions)]
            overlay::for_a_test(app.handle());
            // Started at login: stay in the menu bar instead of opening Settings over whatever
            // the user is starting their day with (the autostart entry passes --minimized).
            if std::env::args().any(|a| a == "--minimized") {
                diag::log("app", "started at login: Settings stays closed");
                commands::conceal_settings(&app.handle());
            } else {
                commands::reveal_settings(&app.handle());
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::Destroyed = event {
                if window.label() == "settings" {
                    brain::settings_closed();
                }
                if window.label() == subtitles::LABEL {
                    subtitles::window_gone(tauri::Manager::app_handle(window));
                }
            }
            // Intercept close event on settings window - hide instead of close
            // Hidden or behind another app: the page also says so itself (blur), but a shortcut must
            // never stay with a page nobody sees.
            #[cfg(target_os = "macos")]
            if let tauri::WindowEvent::Focused(false) = event {
                if window.label() == "settings" {
                    brain::practice_shortcuts(false, None);
                }
            }
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                let label = window.label();
                if label == "settings" || label == "main" {
                    // Prevent the window from being destroyed
                    api.prevent_close();
                    // Hide the window instead (and, on macOS, the Dock icon with it)
                    if label == "settings" {
                        commands::conceal_settings(tauri::Manager::app_handle(window));
                    } else {
                        let _ = window.hide();
                    }
                } else if label == "popup" {
                    api.prevent_close();
                    commands::popup_dismissed(tauri::Manager::app_handle(window));
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::show_settings_window,
            commands::settings_busy,
            commands::take_update_check,
            packaged::is_packaged,
            packaged::packaged_starts_at_login,
            packaged::packaged_start_at_login,
            subtitles::subtitles_supported,
            subtitles::subtitles_toggle,
            subtitles::subtitles_close,
            subtitles::subtitles_are_open,
            subtitles::subtitles_show,
            subtitles::subtitles_place,
            subtitles::subtitles_stop,
            subtitles::subtitles_apps,
            subtitles::computer_plays,
            subtitles::subtitles_listen,
            overlay::overlay_start,
            overlay::overlay_stop,
            overlay::overlay_state,
            overlay::overlay_show,
            overlay::overlay_look,
            overlay::overlay_float,
            overlay::overlay_browser,
            weight::app_weight,
            counts::count,
            counts::count_first,
            counts::counts_due,
            counts::counts_sent,
            subtitles::subtitles_permission,
            subtitles::translation_file,
            subtitles::subtitles_can_speak,
            subtitles::subtitles_say,
            subtitles::subtitles_make,
            subtitles::subtitles_play,
            subtitles::subtitles_forget,
            subtitles::subtitles_finish,
            subtitles::subtitles_hold,
            film_lines::film_lines,
            internet::internet_is_free,
            film_text::film_in_front,
            film_text::film_text,
            brain::set_bindings,
            brain::suspend_mouse_bindings,
            brain::practice_shortcuts,
            brain::last_mic_used,
            brain::shortcut_problems,
            quiet_apps::open_apps,
            computer::computer_model,
            companion::companion_there,
            companion::companion_about,
            companion::companion_tell,
            companion::companion_ticket,
            companion::companion_ends,
            companion_file::companion_arch,
            companion_file::companion_version,
            companion_file::companion_outdated,
            companion_file::companion_get,
            companion_file::companion_settle,
            companion_file::companion_remove,
            companion_file::companion_forget,
            native_audio::native_audio_start,
            native_audio::native_audio_border,
            native_audio::native_audio_hold,
            #[cfg(target_os = "macos")]
            quiet_mic::mic_mode,
            #[cfg(target_os = "macos")]
            quiet_mic::mic_mode_choose,
            native_audio::native_audio_devices,
            native_audio::native_audio_stop,
            native_audio::native_audio_take,
            native_audio::native_audio_cancel,
            native_audio::mic_check_start,
            native_audio::mic_check_stop,
            native_audio::mic_check_sound,
            commands::hide_settings_window,
            commands::quit_app,
            commands::dev_log,
            commands::show_transcript,
            commands::prepare_transcript_window,
            commands::prepare_recording_window,
            commands::hide_transcript,
            secrets::secret_set,
            secrets::secret_get,
            secrets::secret_delete,
            stt_stream::stream_stt_start,
            stt_stream::stream_stt_push,
            stt_stream::stream_stt_finish,
            stt_stream::stream_stt_cancel,
            stt_stream::stream_stt_commit,
            stt_stream::stream_stt_peek,
            stt_stream::stream_stt_other,
            diag::diag_log,
            diag::transcript_debug,
            diag::transcript_debug_enabled,
            diag::transcript_debug_audio,
            diag::diag_report,
            commands::resize_transcript_window,
            commands::recording_layout,
            commands::set_recording_expanded,
            commands::set_recording_small,
            commands::pointer_shape,
            commands::move_with_mouse,
            commands::notch_available,
            stt_stream::stream_stt_release,
            stt_stream::stream_stt_warm,
            commands::show_popup,
            commands::popup_result,
            commands::hide_popup,
            commands::popup_fit,
            commands::update_popup,
            commands::paste_from_popup,
            commands::show_loading,
            commands::hide_loading,
            commands::show_recording,
            commands::popup_displays,
            commands::recording_moved,
            commands::recording_leave_notch,
            commands::hide_recording,
            say::say_aloud,
            strain::computer_strain,
            tray::set_tray_attention,
            tray::set_tray_update,
            keyboard::foreground_context,
            commands::loading_layout,
            commands::loading_state,
            commands::set_loading_state,
            commands::set_loading_expanded,
            history::history_configure,
            history::history_add,
            history::history_film,
            history::history_film_lines,
            history::history_keeps_subtitles,
            history::last_result,
            history::history_correct,
            history::history_list,
            history::history_changes,
            history::history_dictations,
            history::history_delete,
            history::history_set_pinned,
            history::history_clear,
            ocr::screenshot_text,
            ocr::screenshot_preview,
            ocr::text_language,
            fall::fall_open,
            fall::fall_over,
            mascot::mascot_state,
            mascot::mascot_set,
            mascot::mascot_plain_icon,
            mascot::mascot_place,
            mascot::mascot_touch,
            mascot::mascot_grab,
            mascot::mascot_drop,
            mascot::mascot_settle,
            mascot::mascot_call,
            mascot::mascot_called,
            mascot::mascot_do,
            which_language::spoken_language,
            brain::retake_screenshot,
            brain::try_feature,
            brain::set_reading_aloud,
            files::save_file,
            files::show_saved_file,
            files::open_made_file,
            files::recording_begin,
            files::recording_hear,
            files::recording_end,
            brain::stop_reading_aloud,
            ocr::open_screen_recording_settings,
            ocr::screen_recording_status,
            ocr::screen_recording_here,
            ocr::request_screen_recording,
            history::history_image,
            history::history_open_image,
            sound_off::set_audio_muted,
            sound_off::audio_still_muted,
            commands::play_sound,
            commands::set_sound_volume,
            commands::open_accessibility_settings,
            commands::request_accessibility,
            commands::fix_microphone,
            commands::open_microphone_settings,
            commands::request_microphone_access,
            commands::permission_status,
            mouse_hook::mouse_hook_active,
            mouse_hook::restart_mouse_hook,
            mouse_hook::set_mouse_bindings,
            keyboard::save_active_app,
            keyboard::get_target_app,
            keyboard::capture_foreground_hwnd,
            keyboard::get_captured_target_pos,
            keyboard::get_captured_target_pid,
            stt::transcribe_local,
            stt::prewarm_stt,
            stt::stt_model_status,
            stt::download_stt_model,
            mt::mt_model_status,
            mt::translate_local,
            keyboard::capture_and_copy,
            keyboard::simulate_copy,
            keyboard::simulate_copy_direct,
            keyboard::simulate_terminal_copy,
            keyboard::simulate_paste,
            keyboard::simulate_paste_to_app,
            #[cfg(any(target_os = "macos", target_os = "windows"))]
            handover::offer_text,
            #[cfg(any(target_os = "macos", target_os = "windows"))]
            handover::text_taken_later,
            keyboard::restore_focus_to_app,
            keyboard::simulate_terminal_replace,
            terminal::terminal_seen,
            terminal::copied_in_editor_terminal,
            terminal::copied_from_page,
            keyboard::get_terminal_selection,
            keyboard::clipboard_serial,
            keyboard::target_is_terminal,
            mac_rounded_corners::enable_rounded_corners,
            mac_rounded_corners::enable_modern_window_style,
            mac_rounded_corners::reposition_traffic_lights,
        ])
        .build(tauri::generate_context!())
        .expect("error while running tauri application")
        .run(|_app, event| {
            // Clicking the Dock icon while no window is visible. Closing Settings only hides
            // it, so without this the Dock click did nothing and the app looked stuck.
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { .. } = event {
                commands::reveal_settings(_app);
                return;
            }
            // Exits that go through Tauri's own path — the macOS menu's Cmd+Q, an OS
            // shutdown — never reach quit_app or the tray handler, and both exist to
            // restore the system mute a voice session may be holding. Without this, a
            // Cmd+Q mid-dictation left the machine silent (same failure class as
            // issue #14, just on the other platform).
            if let tauri::RunEvent::ExitRequested { code, api, .. } = &event {
                // No code: the last window just closed. That is normal here (Settings and every
                // overlay are closed when unused); the app lives on in the menu bar.
                if code.is_none() {
                    api.prevent_exit();
                    return;
                }
                sound_off::release_mute_if_held();
                counts::ended(_app);
            }
            if let tauri::RunEvent::Exit = &event {
                counts::ended(_app);
            }
        });
}
