# Find my tone in the mix

Compare two to four rigs on a single dry take, first with the band and then in solo. The same part plays at the same point in the song when you switch. The player hides the filenames until you reveal them.

## Try it

Run `npm ci` and `npm run dev` in `web/`, then open [the comparison page](http://localhost:3001/mix.html). Use a browser with Web Audio, offline AudioWorklets and WebAssembly. Serve the app on localhost or HTTPS. The page processes your files in your browser. You can try it without signing in.

1. Export a dry guitar or bass part and a backing track without that part. Start them at the same point. Use mono or stereo WAV files from 0.5 to 30 seconds long, up to 32 MiB each. Choose a musical loop boundary to avoid a click when it repeats.
2. Select both recordings, then choose a 48 kHz `.nam` capture for each rig. For example, try an amp and cab capture against a pedal capture feeding an amp capture and a cabinet WAV. Each stage file can be up to 4 MiB. Cabinet IRs can be mono or stereo and up to two seconds long.
3. Choose **Start blind comparison** and wait for the renders to finish. Press **Play** and switch between the letters. Adjust **Backing level** or choose **Solo**. The backing track keeps its place while muted.
4. Choose **Reveal rigs**, then select the rig you want to keep. **Save solo WAV** downloads the processed part at its matched level as 48 kHz, 24-bit PCM. The WAV excludes the backing.
5. **Save rig** downloads a `.mix.json` file. To reopen it, choose **Edit rigs** and load it into the **First capture** slot. It replaces that whole row. A new comparison calculates fresh playback levels.

**Keep saved rigs private unless you can redistribute their contents.** Each rig contains copies of the original model and IR files. It excludes both recordings. A saved rig is a file for this example. Loading it into a NAM player or pedal requires separate support or conversion.

## Signal path

The browser decodes at 48 kHz, takes the shorter recording as the loop length and folds the dry recording to mono. It runs each chain sequentially in a separate offline context through `neural-amp-modeler-wasm`. Each render starts with the loop's ending, using half a second plus the cabinet impulse duration to prime the model and convolution. Only the next full loop is kept.

Each full-size NAM runs with calibration and normalization off. Gains into and between stages are unity. The optional cabinet is a fully wet convolution with normalization off. The player preserves delay embedded in the capture or impulse. It does not estimate offsets between recordings.

The player rejects silent and DC-only recordings. It preserves the input drive through the whole chain. After rendering, it removes each channel's mean from the completed parts and the backing, then measures RMS across all channels. The solo WAV uses the same centered audio as playback.

The player picks a common RMS target of at most 0.08 and lowers it until every bus has a sample peak of at most 0.45. This leaves headroom for the sum when the backing slider is at 100%. RMS matching reduces level bias, though different spectra can still sound louder or softer. During playback all buffers loop from a common start time and only gains change, with a 6 ms time constant.

## Rig format

Version 1 uses UTF-8 JSON up to 18 MiB. The root has `format` equal to `t3k-mix`, `version` equal to `1`, a `name`, `sampleRate` equal to `48000`, a finite `outputGainDb` from −120 to +120, and a `stages` array. The gain describes the final monitor trim in the original comparison. Keep it separate from model drive.

The ordered stages are one `nam`, optionally another `nam`, then optionally one `ir`. Each object has a `type`, a `name` with its file extension and a `data` string containing standard padded base64 of the original file bytes. Names must be plain basenames of 1 to 128 characters. Only the listed stage types can be loaded. The reader never resolves a path or fetches a model from a saved rig.

## Check the example

Run `node --test src/mix/mix.test.mjs` with Node 24 or newer. The tests cover level matching, invalid audio, 24-bit interleaving, stage order, bad saves and byte-preserving rig reload. Run `npm run build` to check the web build.

For a playback check, compare an amp alone with the same amp followed by a cabinet. Switch while playing, pause, then resume. The cursor should continue through changes and stay still while paused. Save the selected rig and its solo WAV. Replace that row with its saved rig and repeat with the same source clips and competitors. After revealing, export the same chain again. Compare the PCM samples of both WAVs. Finally, try an invalid rig file and check that the existing row stays intact.
