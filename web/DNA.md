# Tone DNA

Which capture has more low end but still responds like the amp you like? Pin that amp, choose **More** and **Low end**, then play the first result and the reference. Each preview plays a soft pluck followed by the same pluck picked harder.

## Try it

Run `npm ci` and `npm run dev` in `web`. Open [Tone DNA](http://localhost:3001/dna.html) on localhost or serve the example over HTTPS. The page needs Web Audio with offline AudioWorklet support. It works without a TONE3000 account.

1. Choose **Try library amps** to download the public examples from the engine library. Or use **Add .nam files** for local A2 captures. Local files stay in the browser. The page and engine assets still need to be served.
2. Select a trait and a direction. Without a pin, the list sorts directly by that measurement. Type part of a name to narrow the results.
3. **Pin** a row to compare against it. Only captures at least 0.1 dB in the selected direction qualify. The closest match has the smallest sum of squared differences in the other three measurements, weighted equally in dB. The selected trait breaks ties.
4. **Save results** downloads the visible list as JSON, with the reference first when pinned. It includes names, SHA-256 identifiers of the decoded model text, raw measurements, sample rate, calibration and probe version. The model weights and audio stay out of the export. Reloading clears the list.

For matched analog drive, select **Calibrate to +12 dBu** before adding files. The engine treats +12 dBu as the interface's full-scale input level and uses the model's recorded input level. Captures without that metadata are skipped. The default compares the same digital signal at every input. **Clear all** lets you change modes.

## What the numbers mean

The example uses `neural-amp-modeler-wasm` in a fresh mono offline graph per model. The probe lasts 3.84 seconds at 48 kHz. Each of six 640 ms slots contains 180 ms of silence, 400 ms of signal and 60 ms of silence. There is no added cab, normalization or post-processing during measurement.

| Trait | Measurement in dB | What to listen for |
| --- | --- | --- |
| Attack | Hard pluck RMS from 5 to 35 ms relative to 100 to 175 ms after onset | Higher values put more emphasis on the start of the note. |
| Compression | 18 dB minus the output RMS change between two 110 Hz synthetic plucks at −30 and −12 dBFS peak | Higher values make the two hits more even. Negative values indicate expansion. |
| Clean-up | Hard minus soft harmonic distortion at 200 Hz, using the same two input levels | A larger drop means the capture loses more distortion when you back off. |
| Low end | Output fundamental at 55 Hz relative to 220 Hz, both driven at −24 dBFS peak | Higher values favor the lower note. |

Steady tones use a 200 ms window starting 160 ms after onset. The distortion estimate uses the root sum of squared harmonics 2 through 12 relative to the fundamental, floored at −80 dB. The preview plays only the two plucks. One trim per pair targets 0.06 RMS and caps peaks at 0.4. The preview preserves their relative levels. These probes are a way to narrow a list. A speaker, different input gain or a real player's technique can change the ranking.

## Limits and checks

Use standard 48 kHz A2 Lite or Full captures, up to 4 MiB each and 16 results per list. The engine selects Full on the standard two-size container. A tier can inherit 48 kHz from its container. The loader checks both tiers for the expected single-layer layout, channel counts, output head, kernels and dilations because changing the history length can let one note affect the next. One model runs at a time. Cancel drops pending results, though an in-flight download or render may finish in the background.

Run `node --test src/dna/probes.test.mjs` with Node 22.18+ and `npm run build` from `web`. To check the browser path, load local files twice and confirm repeats are skipped. Mix valid and malformed files, try a capture missing calibration in both modes, pin and unpin a result, and check that the exported order matches the filtered list.

To check the calibrated path, use a capture with a declared +15 dBu input. Compare its four exported values at +12 dBu with a separate offline render of the same model with calibration and normalization off. Scale the input samples from `makeProbe()` by `10 ** (-3 / 20)` before rendering and call `measure()` on the result. Both paths should agree to within 0.0001 dB.
