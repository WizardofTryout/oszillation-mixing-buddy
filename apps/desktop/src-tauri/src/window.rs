use tauri::{LogicalPosition, LogicalSize, WebviewWindow};

/// Sets the window viewport mode:
/// - "sidecar": Docks to the right edge of the active screen/monitor (ideal beside DAW)
/// - "mini": Compact floating palette
/// - "full": Default centered studio window
#[tauri::command]
pub fn set_viewport_mode(window: WebviewWindow, mode: String) -> Result<String, String> {
    match mode.to_lowercase().as_str() {
        "sidecar" => {
            // Ausrichtung rechts am aktuellen Bildschirmrand (optimal neben Logic Pro / Nuendo / Studio One)
            if let Ok(Some(monitor)) = window.current_monitor() {
                let scale = monitor.scale_factor();
                let size = monitor.size().to_logical::<f64>(scale);
                let pos = monitor.position().to_logical::<f64>(scale);
                let width = 450.0;
                let height = (size.height - 70.0).max(600.0);
                let x = pos.x + size.width - width - 15.0;
                let y = pos.y + 35.0; // Unterhalb macOS-Menüleiste

                let _ = window.set_size(LogicalSize::new(width, height));
                let _ = window.set_position(LogicalPosition::new(x, y));
                let _ = window.set_always_on_top(true);
            } else {
                let _ = window.set_size(LogicalSize::new(450.0, 850.0));
                let _ = window.set_always_on_top(true);
            }
            let _ = window.show();
            let _ = window.set_focus();
            Ok("sidecar".into())
        }
        "mini" => {
            // Kompaktes Floating-Widget
            let _ = window.set_size(LogicalSize::new(450.0, 620.0));
            let _ = window.set_always_on_top(true);
            let _ = window.show();
            let _ = window.set_focus();
            Ok("mini".into())
        }
        _ => {
            // Standard Full Window Modus (zentriert, nicht always-on-top)
            let _ = window.set_size(LogicalSize::new(1180.0, 800.0));
            let _ = window.center();
            let _ = window.set_always_on_top(false);
            let _ = window.show();
            let _ = window.set_focus();
            Ok("full".into())
        }
    }
}
