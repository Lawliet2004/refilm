use thiserror::Error;

/// Time in microseconds (1_000_000 = 1 second).
/// Convert through absolute frame indices to avoid drift from rounded frame durations.
pub type TimeUs = i64;

pub const US_PER_SEC: TimeUs = 1_000_000;
pub const US_PER_MS: TimeUs = 1_000;

#[derive(Debug, Error)]
pub enum TimeParseError {
    #[error("invalid timecode format: {0}")]
    InvalidFormat(String),
}

pub fn secs_to_us(secs: f64) -> TimeUs {
    (secs * US_PER_SEC as f64).round() as TimeUs
}

pub fn us_to_secs(us: TimeUs) -> f64 {
    us as f64 / US_PER_SEC as f64
}

pub fn frame_to_us(frame: i64, fps: f64) -> TimeUs {
    ((frame as f64 / fps) * US_PER_SEC as f64).round() as TimeUs
}

pub fn us_to_frame(us: TimeUs, fps: f64) -> i64 {
    (((us as f64 + 0.5) / US_PER_SEC as f64) * fps).floor() as i64
}

pub fn snap_to_frame(us: TimeUs, fps: f64) -> TimeUs {
    let f = ((us as f64 / US_PER_SEC as f64) * fps).round() as i64;
    frame_to_us(f.max(0), fps)
}

pub fn step_frames(us: TimeUs, delta_frames: i64, fps: f64) -> TimeUs {
    let cur = ((us as f64 / US_PER_SEC as f64) * fps).round() as i64;
    frame_to_us((cur + delta_frames).max(0), fps)
}

/// Format microseconds as Premiere-style SMPTE timecode `HH:MM:SS:FF`
/// (or `HH:MM:SS;FF` for 29.97 / 59.94 drop-frame).
pub fn format_smpte_timecode(us: TimeUs, fps: f64, drop_frame: bool) -> String {
    let neg = us < 0;
    let abs_us = us.unsigned_abs() as f64;
    let safe_fps = if fps.is_finite() && fps > 0.0 {
        fps
    } else {
        30.0
    };
    let nominal_fps = safe_fps.round().max(1.0) as u64;
    let mut frame_num = (((abs_us + 0.5) / US_PER_SEC as f64) * safe_fps).floor() as u64;

    let is_df = drop_frame && (nominal_fps == 30 || nominal_fps == 60);
    if is_df {
        let drop_frames = if nominal_fps == 60 { 4u64 } else { 2u64 };
        let frames_per_min = nominal_fps * 60 - drop_frames;
        let frames_per_10min = nominal_fps * 600 - drop_frames * 9;
        let ten_min_blocks = frame_num / frames_per_10min;
        let rem = frame_num % frames_per_10min;
        let extra_mins = if rem >= drop_frames {
            (rem - drop_frames) / frames_per_min
        } else {
            0
        };
        frame_num += drop_frames * (9 * ten_min_blocks + extra_mins);
    }

    let ff = frame_num % nominal_fps;
    let total_secs = frame_num / nominal_fps;
    let ss = total_secs % 60;
    let total_mins = total_secs / 60;
    let mm = total_mins % 60;
    let hh = total_mins / 60;
    let sep = if is_df { ';' } else { ':' };
    if neg {
        format!("-{hh:02}:{mm:02}:{ss:02}{sep}{ff:02}")
    } else {
        format!("{hh:02}:{mm:02}:{ss:02}{sep}{ff:02}")
    }
}

/// Format microseconds as `HH:MM:SS.mmm`.
pub fn format_timecode(us: TimeUs) -> String {
    let neg = us < 0;
    let abs = us.unsigned_abs();
    let total_ms = abs / 1_000;
    let ms = total_ms % 1_000;
    let total_secs = total_ms / 1_000;
    let secs = total_secs % 60;
    let total_mins = total_secs / 60;
    let mins = total_mins % 60;
    let hours = total_mins / 60;
    if neg {
        format!("-{hours:02}:{mins:02}:{secs:02}.{ms:03}")
    } else {
        format!("{hours:02}:{mins:02}:{secs:02}.{ms:03}")
    }
}

/// Parse flexible time strings: `12.5`, `12.5s`, `500ms`, `01:23.450`, `00:01:23.450`.
pub fn parse_timecode(input: &str) -> Result<TimeUs, TimeParseError> {
    let s = input.trim();
    if s.is_empty() {
        return Err(TimeParseError::InvalidFormat(input.to_string()));
    }
    if let Some(ms_str) = s.strip_suffix("ms") {
        let ms: f64 = ms_str
            .parse()
            .map_err(|_| TimeParseError::InvalidFormat(input.to_string()))?;
        return Ok((ms * US_PER_MS as f64).round() as TimeUs);
    }
    if let Some(sec_str) = s.strip_suffix('s') {
        let secs: f64 = sec_str
            .parse()
            .map_err(|_| TimeParseError::InvalidFormat(input.to_string()))?;
        return Ok(secs_to_us(secs));
    }
    if s.contains(':') {
        let parts: Vec<&str> = s.split(':').collect();
        let (h, m, sec) = match parts.len() {
            2 => {
                let m: f64 = parts[0]
                    .parse()
                    .map_err(|_| TimeParseError::InvalidFormat(input.to_string()))?;
                let sec: f64 = parts[1]
                    .parse()
                    .map_err(|_| TimeParseError::InvalidFormat(input.to_string()))?;
                (0.0, m, sec)
            }
            3 => {
                let h: f64 = parts[0]
                    .parse()
                    .map_err(|_| TimeParseError::InvalidFormat(input.to_string()))?;
                let m: f64 = parts[1]
                    .parse()
                    .map_err(|_| TimeParseError::InvalidFormat(input.to_string()))?;
                let sec: f64 = parts[2]
                    .parse()
                    .map_err(|_| TimeParseError::InvalidFormat(input.to_string()))?;
                (h, m, sec)
            }
            _ => return Err(TimeParseError::InvalidFormat(input.to_string())),
        };
        return Ok(secs_to_us(h * 3600.0 + m * 60.0 + sec));
    }
    let secs: f64 = s
        .parse()
        .map_err(|_| TimeParseError::InvalidFormat(input.to_string()))?;
    Ok(secs_to_us(secs))
}

#[cfg(test)]
mod frame_boundaries {
    use super::*;
    #[test]
    fn microsecond_rounding_preserves_frame_index() {
        for fps in [23.976, 24.0, 25.0, 29.97, 30.0, 59.94, 60.0, 120.0] {
            for f in [1, 2, 11, 131, 450, 7200, 120_003] {
                let us = frame_to_us(f, fps);
                assert_eq!(us_to_frame(us, fps), f);
                assert_eq!(us_to_frame(us - 1, fps), f - 1);
            }
        }
        assert_eq!(
            format_smpte_timecode(frame_to_us(131, 24.), 24., false),
            "00:00:05:11"
        );
    }
}
