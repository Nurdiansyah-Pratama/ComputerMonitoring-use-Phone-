//! Zero-GC Native Rust Core DLL (`phonebox_native.dll`) for PhoneBox Agent.
//! Offloads hot-path operations out of .NET GC into sub-millisecond native Win32/DSP routines:
//! - `pb_fft_analyze_bands`: 2048-pt Hann-windowed radix-2 FFT + 48 log-spaced dB bands + silence fast-gate
//! - `pb_scan_running_mask`: single-pass `CreateToolhelp32Snapshot` bitmask for up to 64 process names (< 0.15 ms)
//! - `pb_read_system_metrics`: zero-alloc `GetSystemTimes` + `GlobalMemoryStatusEx` + uptime
//! - `pb_trim_working_set`: `K32EmptyWorkingSet(GetCurrentProcess())` to keep tray RAM minimal

#![allow(non_snake_case)]

use std::cell::RefCell;
use std::f64::consts::PI;
use std::ffi::CStr;
use std::mem::size_of;
use std::os::raw::c_char;
use std::sync::OnceLock;

use windows::Win32::Foundation::{CloseHandle, FILETIME};
use windows::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
    TH32CS_SNAPPROCESS,
};
use windows::Win32::System::ProcessStatus::K32EmptyWorkingSet;
use windows::Win32::System::SystemInformation::{
    GetTickCount64, GlobalMemoryStatusEx, MEMORYSTATUSEX,
};
use windows::Win32::System::Threading::{GetCurrentProcess, GetSystemTimes};

const FFT_SIZE: usize = 2048;
const MIN_HZ: f64 = 40.0;
const MAX_HZ: f64 = 16000.0;
const FLOOR_DB: f64 = -66.0;
const TOP_DB: f64 = -6.0;
const SLOPE_DB_PER_OCT: f64 = 3.0;

#[repr(C)]
#[derive(Default)]
pub struct PbSystemMetrics {
    pub idle_ticks: u64,
    pub total_ticks: u64,
    pub mem_used_bytes: u64,
    pub mem_total_bytes: u64,
    pub uptime_sec: u64,
}

static HANN_WINDOW: OnceLock<[f64; FFT_SIZE]> = OnceLock::new();

fn hann_window() -> &'static [f64; FFT_SIZE] {
    HANN_WINDOW.get_or_init(|| {
        let mut w = [0.0f64; FFT_SIZE];
        let denom = (FFT_SIZE - 1) as f64;
        for i in 0..FFT_SIZE {
            w[i] = 0.5 * (1.0 - (2.0 * PI * (i as f64) / denom).cos());
        }
        w
    })
}

thread_local! {
    static FFT_BUF: RefCell<([f64; FFT_SIZE], [f64; FFT_SIZE])> = RefCell::new(([0.0; FFT_SIZE], [0.0; FFT_SIZE]));
}

#[inline]
fn filetime_to_u64(ft: FILETIME) -> u64 {
    ((ft.dwHighDateTime as u64) << 32) | (ft.dwLowDateTime as u64)
}

fn fft_in_place(re: &mut [f64; FFT_SIZE], im: &mut [f64; FFT_SIZE]) {
    let n = FFT_SIZE;
    let mut j = 0usize;
    for i in 1..n {
        let mut bit = n >> 1;
        while (j & bit) != 0 {
            j ^= bit;
            bit >>= 1;
        }
        j ^= bit;
        if i < j {
            re.swap(i, j);
            im.swap(i, j);
        }
    }
    let mut len = 2usize;
    while len <= n {
        let ang = -2.0 * PI / (len as f64);
        let (wi, wr) = ang.sin_cos();
        let half = len >> 1;
        let mut i = 0usize;
        while i < n {
            let mut cr = 1.0f64;
            let mut ci = 0.0f64;
            for k in 0..half {
                let a = i + k;
                let b = a + half;
                let tr = re[b] * cr - im[b] * ci;
                let ti = re[b] * ci + im[b] * cr;
                re[b] = re[a] - tr;
                im[b] = im[a] - ti;
                re[a] += tr;
                im[a] += ti;
                let ncr = cr * wr - ci * wi;
                ci = cr * wi + ci * wr;
                cr = ncr;
            }
            i += len;
        }
        len <<= 1;
    }
}

/// Returns encoded Rust core version (major*10000 + minor*100 + patch).
#[no_mangle]
pub extern "C" fn pb_version() -> u32 {
    100 // v0.1.0
}

/// Zero-allocation 2048-point FFT + log-spaced dB spectrum bands (0..100).
/// Returns: 1 = audio analyzed, 0 = silent fast-path (out_bands zeroed), -1 = invalid args.
#[no_mangle]
pub unsafe extern "C" fn pb_fft_analyze_bands(
    samples: *const f32,
    sample_len: i32,
    sample_rate: i32,
    out_bands: *mut i32,
    band_count: i32,
) -> i32 {
    if samples.is_null() || out_bands.is_null() || sample_len != FFT_SIZE as i32 || sample_rate <= 0 || band_count <= 0 {
        return -1;
    }
    let in_slice = std::slice::from_raw_parts(samples, FFT_SIZE);
    let bands = std::slice::from_raw_parts_mut(out_bands, band_count as usize);

    // Silence fast-gate: skip FFT entirely when system audio is silent
    let mut max_abs = 0.0f32;
    for &s in in_slice {
        if s.is_finite() {
            let a = s.abs();
            if a > max_abs {
                max_abs = a;
            }
        }
    }
    if max_abs < 1e-5 {
        bands.fill(0);
        return 0;
    }

    let win = hann_window();
    FFT_BUF.with(|cell| {
        let (ref mut re, ref mut im) = *cell.borrow_mut();
        im.fill(0.0);
        for i in 0..FFT_SIZE {
            let s = in_slice[i];
            re[i] = if s.is_finite() { (s as f64) * win[i] } else { 0.0 };
        }
        fft_in_place(re, im);

        let sr = sample_rate as f64;
        let bin_hz = sr / (FFT_SIZE as f64);
        let top = MAX_HZ.min(sr * 0.5 * 0.95);
        let ratio = top / MIN_HZ;
        let b_cnt = bands.len();
        let b_cnt_f = b_cnt as f64;
        let norm_scale = 4.0 / (FFT_SIZE as f64);
        let db_span = TOP_DB - FLOOR_DB;

        for b in 0..b_cnt {
            let lo = MIN_HZ * ratio.powf((b as f64) / b_cnt_f);
            let hi = MIN_HZ * ratio.powf(((b + 1) as f64) / b_cnt_f);
            let i0 = ((lo / bin_hz).floor() as isize).max(1) as usize;
            let i1 = (((hi / bin_hz).ceil() as isize - 1).min((FFT_SIZE / 2 - 1) as isize)).max(i0 as isize) as usize;

            let mut peak_sq = 0.0f64;
            for i in i0..=i1 {
                let mag_sq = re[i] * re[i] + im[i] * im[i];
                if mag_sq > peak_sq {
                    peak_sq = mag_sq;
                }
            }
            let amp = peak_sq.sqrt() * norm_scale;
            let db = 20.0 * (amp + 1e-9).log10() + SLOPE_DB_PER_OCT * ((lo * hi).sqrt() / 1000.0).log2();
            let norm = ((db - FLOOR_DB) / db_span).clamp(0.0, 1.0);
            bands[b] = (norm * 100.0).round() as i32;
        }
    });
    1
}

/// Scans running Windows processes in a single Toolhelp32 pass (< 0.15 ms, zero managed allocs).
/// `names_csv` is a comma-separated list of up to 64 process names (without `.exe`, case-insensitive).
/// Bit `i` in `*out_mask` is set if name `i` is currently running.
#[no_mangle]
pub unsafe extern "C" fn pb_scan_running_mask(names_csv: *const c_char, out_mask: *mut u64) -> i32 {
    if names_csv.is_null() || out_mask.is_null() {
        return -1;
    }
    *out_mask = 0;
    let Ok(csv) = CStr::from_ptr(names_csv).to_str() else {
        return -1;
    };

    let mut targets: [(&str, usize); 64] = [("", 0); 64];
    let mut target_count = 0usize;
    for (idx, part) in csv.split(',').enumerate() {
        if idx >= 64 {
            break;
        }
        let trimmed = part.trim();
        if !trimmed.is_empty() {
            targets[target_count] = (trimmed, idx);
            target_count += 1;
        }
    }
    if target_count == 0 {
        return 0;
    }

    let Ok(snap) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) else {
        return -2;
    };
    let mut entry = PROCESSENTRY32W {
        dwSize: size_of::<PROCESSENTRY32W>() as u32,
        ..Default::default()
    };

    let mut mask = 0u64;
    let mut name_buf = [0u8; 260];
    if Process32FirstW(snap, &mut entry).is_ok() {
        loop {
            // Convert UTF-16 exe name to lowercase ASCII without `.exe` suffix on stack
            let mut len = 0usize;
            for &ch in entry.szExeFile.iter() {
                if ch == 0 || len >= name_buf.len() {
                    break;
                }
                name_buf[len] = if ch < 128 {
                    (ch as u8).to_ascii_lowercase()
                } else {
                    b'?'
                };
                len += 1;
            }
            if len > 4 && &name_buf[len - 4..len] == b".exe" {
                len -= 4;
            }
            if let Ok(proc_name) = std::str::from_utf8(&name_buf[..len]) {
                for &(target, bit_idx) in &targets[..target_count] {
                    if (mask & (1u64 << bit_idx)) == 0 && proc_name.eq_ignore_ascii_case(target) {
                        mask |= 1u64 << bit_idx;
                    }
                }
            }
            if Process32NextW(snap, &mut entry).is_err() {
                break;
            }
        }
    }
    let _ = CloseHandle(snap);
    *out_mask = mask;
    0
}

/// Reads CPU system times, RAM usage, and uptime via native Win32 APIs (zero GC allocs).
#[no_mangle]
pub unsafe extern "C" fn pb_read_system_metrics(out: *mut PbSystemMetrics) -> i32 {
    if out.is_null() {
        return -1;
    }
    let mut m = PbSystemMetrics::default();

    let mut idle = FILETIME::default();
    let mut kernel = FILETIME::default();
    let mut user = FILETIME::default();
    if GetSystemTimes(Some(&mut idle), Some(&mut kernel), Some(&mut user)).is_ok() {
        m.idle_ticks = filetime_to_u64(idle);
        m.total_ticks = filetime_to_u64(kernel).wrapping_add(filetime_to_u64(user));
    }

    let mut mem = MEMORYSTATUSEX {
        dwLength: size_of::<MEMORYSTATUSEX>() as u32,
        ..Default::default()
    };
    if GlobalMemoryStatusEx(&mut mem).is_ok() {
        m.mem_total_bytes = mem.ullTotalPhys;
        m.mem_used_bytes = mem.ullTotalPhys.saturating_sub(mem.ullAvailPhys);
    }

    m.uptime_sec = GetTickCount64() / 1000;
    *out = m;
    0
}

/// Trims unused physical RAM pages of the current process back to Windows.
#[no_mangle]
pub unsafe extern "C" fn pb_trim_working_set() -> i32 {
    if K32EmptyWorkingSet(GetCurrentProcess()).as_bool() {
        1
    } else {
        0
    }
}
