# Find my tone in the mix

Build two to four signal chains or run a blind Tone Arena tournament with up to 64 rigs. Switch sounds at the same point in a dry performance, first with the band and then in solo.

## Try it

Run `npm ci` and `npm run dev` in `web/`, then open [the comparison page](http://localhost:3001/mix.html). Use a browser with Web Audio, offline AudioWorklets and WebAssembly. Serve the app on localhost or HTTPS. The page processes your files in your browser. You can try it without signing in.

1. Select a dry guitar or bass part or [record a riff](#record-a-riff). You can add a backing track without your part. Start the two clips at the same point. Use mono or stereo WAV files from 0.5 to 30 seconds long, up to 32 MiB each. Choose a musical loop boundary to avoid a click when it repeats.
2. Choose a 48 kHz `.nam` capture for each rig. For example, try an amp and cab capture against a pedal capture feeding an amp capture and a cabinet WAV. Each stage file can be up to 4 MiB. Cabinet IRs can be mono or stereo and up to two seconds long.
3. Choose **Start blind comparison** and wait for the renders to finish. Press **Play** and switch between the letters. With a backing track you can adjust **Backing level** or choose **Solo**. The backing track keeps its place while muted.
4. Choose **Reveal rigs**, then select the rig you want to keep. **Save solo WAV** downloads the processed part at its matched level as 48 kHz, 24-bit PCM. The WAV excludes the backing.
5. **Save rig** downloads a `.mix.json` file. To reopen it, choose **Edit rigs** and load it into the **First capture** slot. It replaces that whole row. A new comparison calculates fresh playback levels.

**Keep saved rigs private unless you can redistribute their contents.** Each rig contains copies of the original model and IR files. It excludes both recordings. A saved rig is a file for this example. Loading it into a NAM player or pedal requires separate support or conversion.

## Record a riff

Connect your instrument to **input 1** and set the interface as the browser's default input. Choose **Record DI** and allow microphone access on localhost or HTTPS. Wait for the timer, play a riff and choose **Stop and use**. The page records up to 30 seconds, without routing the input to speakers or playing the backing during capture.

The recorder requests stereo when available and accepts mono devices. It keeps only the first channel the browser supplies, so an unused second input does not halve the instrument level. It requests automatic gain, echo cancellation and noise suppression off. Actual input processing depends on the device and browser. The recorder uses the browser's default audio context rate and the WAV decoder to resample to 48 kHz when needed. Imported stereo WAVs still use the average of both channels.

The page uses a local 48 kHz, 24-bit mono WAV as the dry take. It releases the input when you stop or cancel. Cancelling or recording less than half a second keeps the previous take. You can compare the riff on its own or add a backing file. For precise alignment with a backing track, export both clips from the same start point in your recording software.

## Tone Arena

1. Record or load the dry take and optionally add a backing track. Select **Tone Arena** and pick 2 to 64 files together. Each 48 kHz `.nam` is one contestant. For a complete chain with a cabinet or pedal, include a saved `.mix.json` instead.
2. Select **Start Tone Arena**. The player draws groups of two to four at random. Press **Play**, switch between letters and choose **Advance** to send your favorite to the next round. Letters are local to each group.
3. Keep picking one favorite per group. For example, 32 rigs give eight groups, then two groups, then a final pair. In the final, **Pick and reveal** locks in your winner. Save the winning rig or solo WAV as above.

Before the draw the browser opens every saved rig, loads each model in a shared test worklet and decodes each cabinet impulse. Each rig has its own 60-second timeout. This catches broken saves and incompatible models before the first vote. Only the current group is rendered, so errors specific to the sound of the chain, such as a silent output, may still appear during a later round.

The browser keeps file references for the draw, reopens saved chains on demand and renders returning winners again. Each group has its own RMS match. Switching within a group keeps the playhead running. Advancing stops playback to prepare the next group. **Cancel** during preparation or **Edit rigs** during playback ends the tournament and keeps the file selection. An in-flight browser decode or offline render may finish in the background. The player discards its result.

## Switching by keyboard or pedal

Use **Previous** and **Next** or the left and right arrow keys in either mode. The arrows still adjust the backing slider when it has focus. In a browser with Web MIDI, choose **Enable MIDI** and allow input access. Set your footswitch to send one of these pairs on any channel.

| Message | Previous | Next |
| --- | --- | --- |
| Momentary control change | CC 80 | CC 81 |
| Note on | 60 | 62 |
| Program change (zero-based) | 0 | 1 |

Use a value of at least 64 on press and below 64 on release for control changes. The player ignores note releases. **Disable MIDI** stops listening. Keyboard and buttons also work if MIDI permission is denied.

## Signal path

The browser decodes at 48 kHz, takes the dry recording or the shorter of two recordings as the loop length and folds the dry recording to mono. It runs each chain sequentially in a separate offline context through `neural-amp-modeler-wasm`. Each render starts with the loop's ending, using half a second plus the cabinet impulse duration to prime the model and convolution. Only the next full loop is kept.

Each full-size NAM runs with calibration and normalization off. Gains into and between stages are unity. The optional cabinet is a fully wet convolution with normalization off. The player preserves delay embedded in the capture or impulse. It does not estimate offsets between recordings.

The player rejects silent and DC-only recordings. It preserves the input drive through the whole chain. After rendering, it removes each channel's mean from the completed parts and the backing, then measures RMS across all channels. The solo WAV uses the same centered audio as playback.

The player picks a common RMS target of at most 0.08 and lowers it until every bus has a sample peak of at most 0.45. This leaves headroom for the sum when the backing slider is at 100%. RMS matching reduces level bias, though different spectra can still sound louder or softer. During playback all buffers loop from a common start time and only gains change, with a 6 ms time constant.

## Rig format

Version 1 uses UTF-8 JSON up to 18 MiB. The root has `format` equal to `t3k-mix`, `version` equal to `1`, a `name`, `sampleRate` equal to `48000`, a finite `outputGainDb` from −120 to +120, and a `stages` array. The gain describes the final monitor trim in the original comparison. Keep it separate from model drive.

The ordered stages are one `nam`, optionally another `nam`, then optionally one `ir`. Each object has a `type`, a `name` with its file extension and a `data` string containing standard padded base64 of the original file bytes. Names must be plain basenames of 1 to 128 characters. Only the listed stage types can be loaded. The reader never resolves a path or fetches a model from a saved rig.

## Check the example

Run `node --test src/mix/mix.test.mjs` with Node 24 or newer. Tests cover recording length and sample delivery, every arena size, MIDI switching, cancellation, level matching, invalid audio, 24-bit interleaving, stage order, bad saves and byte-preserving rig reload. Run `npm run build` to check the web build.

For a playback check, compare an amp alone with the same amp followed by a cabinet. Switch while playing, pause, then resume. The cursor should continue through changes and stay still while paused. Save the selected rig and its solo WAV. Replace that row with its saved rig and repeat with the same source clips and competitors. After revealing, export the same chain again. Compare the PCM samples of both WAVs. Finally, try an invalid rig file and check that the existing row stays intact.
