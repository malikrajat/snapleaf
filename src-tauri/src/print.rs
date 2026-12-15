use std::collections::HashMap;
use std::sync::OnceLock;

use parking_lot::Mutex;
use tauri::AppHandle;

static JOBS: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();

fn jobs() -> &'static Mutex<HashMap<String, String>> {
    JOBS.get_or_init(|| Mutex::new(HashMap::new()))
}

pub fn print_image(app: &AppHandle, data_url: &str) -> Result<(), String> {
    let token = uuid::Uuid::new_v4().simple().to_string();
    jobs().lock().insert(token.clone(), data_url.to_string());
    if let Err(error) = crate::windowing::show_print(app, &token) {
        jobs().lock().remove(&token);
        return Err(error.to_string());
    }
    Ok(())
}

pub fn take_job(token: &str) -> Option<String> {
    jobs().lock().remove(token)
}

pub fn finish_job(token: &str) -> Option<String> {
    jobs().lock().remove(token)
}
