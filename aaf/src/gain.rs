//! AAF audio gain (AMWA AS-01 §12.17). Slot operations wrap the Sequence,
//! while clip operations wrap the individual SourceClip. Amplitudes are
//! linear multipliers. Control point coordinates use the duration of the
//! enclosing operation in samples, including any filler on a track.
use super::*;
use storage::*;
use uuid::Uuid;

mod decode;
mod encode;
pub(super) use decode::Reader;
pub(super) use encode::wrap;

type Auid = [u8; 16];
const MONO: Auid = Uuid::from_u128(0x9d2ea894_0968_11d3_8a38_0050040ef7d2).to_bytes_le();
// StereoAudioGain is the distinct SDK operation for interleaved stereo.
const STEREO: Auid = Uuid::from_u128(0x9d2ea895_0968_11d3_8a38_0050040ef7d2).to_bytes_le();
const AMPLITUDE: Auid = Uuid::from_u128(0xe4962321_2267_11d3_8a4c_0050040ef7d2).to_bytes_le();
const LINEAR: Auid = Uuid::from_u128(0x5b6c85a4_0ede_11d3_80a9_006008143e6f).to_bytes_le();
const RATIONAL: Auid = Uuid::from_u128(0x03010100_0000_0000_060e_2b3401040101).to_bytes_le();

pub(super) const MAX_POINTS: usize = 50_000;
const MAX_LANE: usize = 10_000;
const SCALE: u64 = 100_000_000;

pub(super) fn unity() -> f64 {
    1.0
}
pub(super) fn is_unity(value: &f64) -> bool {
    *value == 1.0
}
pub(super) fn zero(value: &u64) -> bool {
    *value == 0
}

// Both numerator and denominator must fit a signed Int32. Reduce before
// checking so exact knots on long tracks can still be exchanged.
fn ratio(n: u64, d: u64) -> Result<[u8; 8]> {
    check(d > 0)?;
    let (mut a, mut b) = (n, d);
    while b != 0 {
        (a, b) = (b, a % b);
    }
    let n = i32::try_from(n / a).map_err(|_| invalid())?;
    let d = i32::try_from(d / a).map_err(|_| invalid())?;
    let mut bytes = [0; 8];
    bytes[..4].copy_from_slice(&n.to_le_bytes());
    bytes[4..].copy_from_slice(&d.to_le_bytes());
    Ok(bytes)
}

fn scaled(value: f64) -> Result<u64> {
    check((0.0..=4.0).contains(&value))?;
    let n = (value * SCALE as f64).round() as u64;
    check(value == 0.0 || n > 0)?;
    Ok(n)
}

impl Edit {
    // Establish the representable edit once before comparing independent
    // readbacks. No timing fields are rounded or shifted in this pass.
    pub(super) fn prepare_export(&mut self) -> Result<()> {
        fn canonical(value: &mut f64) -> Result<()> {
            *value = scaled(*value)? as f64 / SCALE as f64;
            Ok(())
        }
        self.validate()?;
        for t in &mut self.tracks {
            canonical(&mut t.volume)?;
            for p in &mut t.gain_points {
                canonical(&mut p.value)?;
            }
            for c in &mut t.clips {
                canonical(&mut c.gain)?;
            }
        }
        Ok(())
    }
}

impl Track {
    pub(super) fn validate_mix(&self, sources: &[Source]) -> Result<()> {
        check((0.0..=4.0).contains(&self.volume) && self.gain_points.len() <= MAX_LANE)?;
        if self.volume == 1.0 && self.gain_points.is_empty() {
            return Ok(());
        }
        let mut channels = None;
        for clip in &self.clips {
            let ch = sources.get(clip.source).ok_or_else(invalid)?.channels;
            check(channels.replace(ch).is_none_or(|previous| previous == ch))?;
        }
        check(channels.is_some())?;
        let mut previous = None;
        for p in &self.gain_points {
            check(
                (0.0..=4.0).contains(&p.value)
                    && p.sample <= self.length
                    && previous.replace(p.sample).is_none_or(|s| p.sample > s),
            )?;
            ratio(p.sample, self.length)?;
        }
        Ok(())
    }
}

impl Clip {
    pub(super) fn validate_gain(&self) -> Result<()> {
        check(
            (0.0..=4.0).contains(&self.gain)
                && self.fade_in <= self.length
                && self.fade_out <= self.length - self.fade_in,
        )?;
        for edge in [self.fade_in, self.fade_out] {
            if edge > 0 {
                ratio(edge, self.length)?;
            }
        }
        Ok(())
    }

    // Use one VaryingValue for both edges including a triangular envelope
    // whose knees meet. A muted clip still needs an editable envelope, so
    // wrap only that case in a separate zero ConstantValue.
    pub(super) fn envelope(&self) -> (f64, Vec<GainPoint>) {
        if self.fade_in == 0 && self.fade_out == 0 {
            return (self.gain, Vec::new());
        }
        let (level, peak) = if self.gain == 0.0 {
            (0.0, 1.0)
        } else {
            (1.0, self.gain)
        };
        let mut points = Vec::with_capacity(4);
        if self.fade_in > 0 {
            points.push(GainPoint {
                sample: 0,
                value: 0.0,
            });
        }
        points.push(GainPoint {
            sample: self.fade_in,
            value: peak,
        });
        if self.fade_in < self.length - self.fade_out {
            points.push(GainPoint {
                sample: self.length - self.fade_out,
                value: peak,
            });
        }
        if self.fade_out > 0 {
            points.push(GainPoint {
                sample: self.length,
                value: 0.0,
            });
        }
        (level, points)
    }
}

#[cfg(test)]
mod tests;
