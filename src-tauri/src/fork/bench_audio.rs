//! The equalizer's work for one tick, as audio.rs's capture loop does it about 30 times a second while it listens: the newest
//! samples windowed, the FFT, the four bands and the twelve spectrum bands metered, the readings rounded. A child of audio.rs,
//! the only place its private steps are seen from; the micro-benchmarks (src-tauri/benches/hot.rs) reach it through
//! fork::bench. The steps are the loop's own functions, in the loop's order.

use super::{frame, meter, settle, spectrum_edges, BANDS, FFT_SIZE, SPECTRUM};
use rustfft::{num_complex::Complex, Fft, FftPlanner};
use std::collections::VecDeque;
use std::sync::Arc;

pub struct Tick {
    fft: Arc<dyn Fft<f32>>,
    window: Vec<f32>,
    buffer: Vec<Complex<f32>>,
    sample_rate: f32,
    levels: [f32; 4],
    peaks: [f32; 4],
    spectrum: [f32; SPECTRUM],
    spectrum_peaks: [f32; SPECTRUM],
}

impl Tick {
    /// What the loop sets up once, before its first tick.
    pub fn new(sample_rate: f32) -> Self {
        Tick {
            fft: FftPlanner::<f32>::new().plan_fft_forward(FFT_SIZE),
            window: (0..FFT_SIZE).map(|i| 0.5 - 0.5 * (2.0 * std::f32::consts::PI * i as f32 / FFT_SIZE as f32).cos()).collect(),
            buffer: vec![Complex::new(0.0, 0.0); FFT_SIZE],
            sample_rate,
            levels: [0.0; 4],
            peaks: [1e-3; 4],
            spectrum: [0.0; SPECTRUM],
            spectrum_peaks: [1e-3; SPECTRUM],
        }
    }

    /// One tick on `ring`; the sum of the readings, so nothing is optimised away.
    pub fn run(&mut self, ring: &VecDeque<f32>) -> f32 {
        frame(ring, &self.window, &mut self.buffer);
        self.fft.process(&mut self.buffer);
        let bin_hz = self.sample_rate / FFT_SIZE as f32;
        for (band, &(lo, hi)) in BANDS.iter().enumerate() {
            let (from, to) = ((lo / bin_hz) as usize, ((hi / bin_hz) as usize).min(FFT_SIZE / 2));
            meter(&self.buffer[from..to.max(from + 1)], &mut self.peaks[band], &mut self.levels[band]);
        }
        let edges = spectrum_edges(bin_hz);
        for band in 0..SPECTRUM {
            meter(&self.buffer[edges[band]..edges[band + 1]], &mut self.spectrum_peaks[band], &mut self.spectrum[band]);
        }
        settle(self.levels).iter().sum::<f32>() + settle(self.spectrum).iter().sum::<f32>()
    }
}

/// Samples as the loop keeps them: twice FFT_SIZE of a chord with a little noise, at `sample_rate`.
pub fn ring(sample_rate: f32) -> VecDeque<f32> {
    let mut noise = 0x2545_f491_u32;
    (0..FFT_SIZE * 2)
        .map(|i| {
            noise ^= noise << 13;
            noise ^= noise >> 17;
            noise ^= noise << 5;
            let t = i as f32 / sample_rate;
            let tone: f32 = [110.0f32, 440.0, 1760.0, 7040.0].iter().map(|hz| (2.0 * std::f32::consts::PI * hz * t).sin() * 0.2).sum();
            tone + (noise as f32 / u32::MAX as f32 - 0.5) * 0.02
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_tick_of_music_moves_the_bars() {
        let mut tick = Tick::new(48_000.0);
        let ring = ring(48_000.0);
        let first = tick.run(&ring);
        assert!(first > 0.0, "{first}");
        assert!(tick.levels.iter().all(|l| (0.0..=1.0).contains(l)));
        assert!(tick.run(&VecDeque::new()) < tick.run(&ring) + 1.0);
    }
}
