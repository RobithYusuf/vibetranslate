//! How well a microphone hears somebody: how loud the voice is, how loud the room, and whether the
//! loudest parts are cut off. Everything in dB below the loudest a recording can hold (dBFS).
use serde::Serialize;

/// Power is kept for pieces this long, 512 samples at 16 kHz.
pub const PIECE: usize = 512;
/// Nothing is quieter than this: a dead input, or exact zeros.
pub const SILENT_DB: f32 = -100.0;

#[derive(Serialize, Clone, Copy, Default, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Heard {
    /// The voice while somebody speaks; None when nobody did for long enough.
    pub voice_db: Option<f32>,
    /// The room between the words; None when it was never quiet.
    pub noise_db: Option<f32>,
    /// Of the time spoken, how much was too loud for the microphone (0 to 1).
    pub clipped: f32,
    pub spoken_ms: u32,
}

/// The pieces of one recording, as the microphone delivered them (before any boost).
#[derive(Default)]
pub struct Pieces {
    power: Vec<f32>,
    cut: Vec<bool>,
    sum: f32,
    n: usize,
    at_top: usize,
}

pub fn db(power: f32) -> f32 {
    (10.0 * power.max(1e-10).log10()).max(SILENT_DB)
}

impl Pieces {
    /// `raw`: the sample itself; `h`: the same without the rumble below the voice; `len`: samples in a piece.
    pub fn push(&mut self, raw: f32, h: f32, len: usize) {
        self.sum += h * h;
        self.n += 1;
        self.at_top += usize::from(raw.abs() >= 0.985);
        if self.n >= len {
            self.power.push(self.sum / self.n as f32);
            // One sample at the top is a click; a cut off wave stays there.
            self.cut.push(self.at_top >= 3);
            (self.sum, self.n, self.at_top) = (0.0, 0, 0);
        }
    }

    /// `spoken`: where the voice detector heard somebody, in samples at 16 kHz.
    pub fn heard(&self, spoken: &[(usize, usize)]) -> Heard {
        let within = |i: usize, margin: usize| {
            let (from, to) = (i * PIECE, (i + 1) * PIECE);
            spoken.iter().any(|&(a, b)| to + margin > a && from < b + margin)
        };
        let voice: Vec<usize> = (0..self.power.len()).filter(|&i| within(i, 0)).collect();
        // A word's end still rings for a moment.
        let mut room: Vec<f32> = (0..self.power.len()).filter(|&i| !within(i, 16_000 / 4)).map(|i| self.power[i]).collect();
        room.sort_by(f32::total_cmp);
        let spoken_ms = (voice.len() * PIECE / 16) as u32;
        let voice_db = (spoken_ms >= 400).then(|| {
            // The pauses the detector left inside are not the voice: only what is within 20 dB of the loudest.
            let top = voice.iter().map(|&i| self.power[i]).fold(0.0, f32::max);
            let loud: Vec<f32> = voice.iter().map(|&i| self.power[i]).filter(|&p| p >= top / 100.0).collect();
            db(loud.iter().sum::<f32>() / loud.len().max(1) as f32)
        });
        Heard {
            voice_db,
            // The middle one: a chair or a key does not count as the room.
            noise_db: (room.len() >= 8).then(|| db(room[room.len() / 2])),
            clipped: voice.iter().filter(|&&i| self.cut[i]).count() as f32 / voice.len().max(1) as f32,
            spoken_ms,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pieces(of: impl Fn(f32) -> f32, seconds: f32) -> Pieces {
        let mut p = Pieces::default();
        for n in 0..(seconds * 16_000.0) as usize {
            let x = of(n as f32 / 16_000.0).clamp(-1.0, 1.0);
            p.push(x, x, PIECE);
        }
        p
    }

    #[test]
    fn a_voice_and_its_room() {
        let tone = |t: f32, a: f32| a * (t * 440.0 * std::f32::consts::TAU).sin();
        // A second of room, two of voice, a second of room.
        let p = pieces(|t| if (1.0..3.0).contains(&t) { tone(t, 0.1) } else { tone(t, 0.001) }, 4.0);
        let h = p.heard(&[(16_000, 48_000)]);
        assert!((h.voice_db.unwrap() + 23.0).abs() < 0.5, "{h:?}");
        assert!((h.noise_db.unwrap() + 63.0).abs() < 0.5, "{h:?}");
        assert_eq!(h.clipped, 0.0);
        let p = pieces(|t| tone(t, if (1.0..3.0).contains(&t) { 3.0 } else { 0.001 }), 4.0);
        assert!(p.heard(&[(16_000, 48_000)]).clipped > 0.9);
    }

    #[test]
    fn nobody_spoke() {
        let h = pieces(|_| 0.0, 2.0).heard(&[]);
        assert_eq!((h.voice_db, h.noise_db, h.spoken_ms), (None, Some(SILENT_DB), 0));
        assert_eq!(Pieces::default().heard(&[(0, 9_000)]), Heard::default());
    }
}
