//! The package becomes visible with a single same-filesystem rename. Never
//! emulate no-replace with an existence check followed by a replacing rename.
#[cfg(any(target_os = "linux", target_os = "macos"))]
mod os {
    use rustix::fs::{renameat_with, statvfs, RenameFlags, CWD};
    use std::{io::Result, path::Path};

    pub fn available(path: &Path) -> Result<u64> {
        let fs = statvfs(path)?;
        Ok(fs.f_bavail.saturating_mul(fs.f_frsize))
    }

    pub fn publish(stage: &Path, output: &Path) -> Result<()> {
        Ok(renameat_with(
            CWD,
            stage,
            CWD,
            output,
            RenameFlags::NOREPLACE,
        )?)
    }
}

#[cfg(windows)]
mod os {
    use std::{
        io::{self, Result},
        os::windows::ffi::OsStrExt,
        path::Path,
        ptr::null_mut,
    };
    use windows_sys::Win32::Storage::FileSystem::{GetDiskFreeSpaceExW, MoveFileW};

    fn wide(path: &Path) -> Result<Vec<u16>> {
        let mut units: Vec<_> = path.as_os_str().encode_wide().collect();
        if units.contains(&0) {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        units.push(0);
        Ok(units)
    }

    pub fn available(path: &Path) -> Result<u64> {
        let path = wide(path)?;
        let mut bytes = 0;
        // SAFETY: a terminated path and writable byte count live for the call.
        if unsafe { GetDiskFreeSpaceExW(path.as_ptr(), &mut bytes, null_mut(), null_mut()) } == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(bytes)
    }

    pub fn publish(stage: &Path, output: &Path) -> Result<()> {
        let from = wide(stage)?;
        let to = wide(output)?;
        // SAFETY: both buffers are NUL-terminated and live for the call.
        // MoveFileW fails when another entry already occupies the destination.
        if unsafe { MoveFileW(from.as_ptr(), to.as_ptr()) } == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }
}

#[cfg(not(any(target_os = "linux", target_os = "macos", windows)))]
mod os {
    use std::{
        io::{ErrorKind, Result},
        path::Path,
    };
    pub fn available(_: &Path) -> Result<u64> {
        Err(ErrorKind::Unsupported.into())
    }
    pub fn publish(_: &Path, _: &Path) -> Result<()> {
        Err(ErrorKind::Unsupported.into())
    }
}
pub use os::{available, publish};
