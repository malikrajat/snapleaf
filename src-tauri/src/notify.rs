use tauri_plugin_notification::NotificationExt;

pub fn notify(_icon: Option<&std::path::Path>, title: &str, body: &str) {
    let Some(app) = crate::runtime::app() else {
        return;
    };
    let _ = app.notification().builder().title(title).body(body).show();
}
