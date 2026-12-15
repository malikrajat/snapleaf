use std::path::PathBuf;

/// True when Snapleaf is running with MSIX / Microsoft Store package identity.
pub fn is_packaged() -> bool {
    #[cfg(target_os = "windows")]
    {
        use windows::Win32::Storage::Packaging::Appx::GetCurrentPackageFullName;

        let mut length = 0u32;
        let status = unsafe { GetCurrentPackageFullName(&mut length, None) };
        // ERROR_INSUFFICIENT_BUFFER (122) means a package identity exists and a
        // buffer is required; APPMODEL_ERROR_NO_PACKAGE is 15700.
        status.0 == 122 || status.0 == 0
    }
    #[cfg(not(target_os = "windows"))]
    {
        false
    }
}

/// Stable user-facing launch path for a packaged app.
///
/// Package install folders under WindowsApps change on every Store update, so
/// a login item must point at the AppExecutionAlias instead of the versioned
/// executable path.
pub fn stable_launch_path() -> Option<PathBuf> {
    #[cfg(target_os = "windows")]
    {
        if is_packaged() {
            let local_app_data = std::env::var_os("LOCALAPPDATA")?;
            let alias = PathBuf::from(local_app_data)
                .join("Microsoft")
                .join("WindowsApps")
                .join("Snapleaf.exe");
            if alias.is_file() {
                return Some(alias);
            }
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unpackaged_development_build_has_no_package_identity() {
        assert!(!is_packaged());
        assert!(stable_launch_path().is_none());
    }
}
