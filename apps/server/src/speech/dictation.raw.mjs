let speech;
let model;
let threads;
let vadModel;
let vad;
let session;
let offlineSession;
let stream;
let audio;
let options;
let nativeStreaming;
let lowLatency;
let useVad;
let scored;
let revision;
let texts;
let heardAudio;
const warnVad = () =>
  console.warn(
    "Silero silence filtering unavailable; preserving raw recording and using bounded ASR chunks.",
  );
const resetAsr = () => {
  if (stream) stream.reset();
  if (session) session.dispose();
  if (offlineSession) offlineSession.dispose();
  stream = session = offlineSession = undefined;
};
const newAudio = (filterSilence) =>
  createSpeechAudio({
    frameSamples: 512,
    filterSilence,
    nativeStreaming,
    longForm: model.supports("long_form"),
    maxAudioMs: model.capabilities.maxAudioMs,
  });
const openAsr = async () => {
  if (nativeStreaming) {
    session = model.createSession(threads);
    stream = await session.stream(lowLatency ? { ...options, family: lowLatency } : options);
  }
};
const disposeVad = () => {
  vad?.dispose();
  vadModel?.dispose();
  vad = vadModel = undefined;
};
const loadVad = async (vadPath) => {
  if (vadModel) return;
  vadModel = await speech.TranscribeModel.load(vadPath, { backend: "cpu" });
  if (vadModel.vadInfo.sampleRate !== 16000 || vadModel.vadInfo.frameSamples !== 512)
    throw new Error("Unsupported Silero model frames.");
  vad = vadModel.createVadSession({ nThreads: 1 });
};
const begin = async (message, live) => {
  resetAsr();
  options = message.options;
  nativeStreaming = live && model.capabilities.supportsStreaming;
  texts = [];
  scored = revision = 0;
  heardAudio = false;
  useVad =
    Boolean(message.vadPath) &&
    (message.filterSilence || (!nativeStreaming && !model.supports("long_form")));
  if (useVad) {
    try {
      await loadVad(message.vadPath);
      await vad.streamReset();
    } catch {
      disposeVad();
      useVad = false;
      warnVad();
    }
  }
  audio = newAudio(useVad && message.filterSilence);
  await openAsr();
};
const transcribe = async (pcm) => {
  try {
    // One session serves every chunk of a recording. model.transcribe would open its own with
    // the library's default thread count.
    offlineSession ??= model.createSession(threads);
    texts.push((await offlineSession.run(pcm, options)).text);
  } catch (error) {
    // A session that failed a run is not trusted with the next one.
    offlineSession?.dispose();
    offlineSession = undefined;
    if (
      (error?.constructor?.name !== "OutputTruncated" &&
        error?.constructor?.name !== "InputTooLong") ||
      pcm.length <= 4000
    )
      throw error;
    const middle = Math.floor(pcm.length / 2);
    await transcribe(pcm.subarray(0, middle));
    await transcribe(pcm.subarray(middle));
  }
};
const decode = async (final) => {
  let preview = null;
  for (const pcm of audio.take(final)) {
    if (!pcm.length) continue;
    heardAudio = true;
    if (nativeStreaming) {
      const update = await stream.feed(pcm);
      if (update.committedChanged || update.tentativeChanged) {
        const text = stream.text;
        preview = { committed: text.committed, tentative: text.tentative };
      }
    } else {
      await transcribe(pcm);
      preview = { committed: texts.join(" ").trim(), tentative: "" };
    }
  }
  return preview;
};
const feed = async (pcm, final = false) => {
  if (pcm) audio.append(pcm);
  try {
    if (useVad) {
      if (pcm) {
        const result = await vad.streamFeed(pcm);
        audio.score(result.firstFrame, result.probs);
        if (result.firstFrame + result.probs.length !== Math.floor(audio.samples() / 512))
          throw new Error("Incomplete Silero frames.");
      }
      if (final) {
        const result = await vad.streamFlush();
        audio.score(result.firstFrame, result.probs);
        if (result.firstFrame + result.probs.length !== Math.ceil(audio.samples() / 512))
          throw new Error("Incomplete Silero tail.");
      }
    } else {
      const count = final ? Math.ceil(audio.samples() / 512) : Math.floor(audio.samples() / 512);
      audio.score(scored, new Array(count - scored).fill(1));
      scored = count;
    }
  } catch {
    // Replay on optional VAD failure, including audio it had withheld; ASR errors stay separate.
    const raw = audio.audio();
    useVad = false;
    warnVad();
    resetAsr();
    texts = [];
    heardAudio = false;
    audio = newAudio(false);
    audio.append(raw);
    scored = final ? Math.ceil(raw.length / 512) : Math.floor(raw.length / 512);
    audio.score(0, new Array(scored).fill(1));
    await openAsr();
  }
  return await decode(final);
};
// SCIENT-FORK:START — both speaker models run in the speech subprocess.
let diarizer;
let diarizeStream;
let pyannote;
let heardChunks;
const toTurns = (segments) =>
  segments.map((segment) => ({
    start: segment.t0Ms / 1000,
    end: segment.t1Ms / 1000,
    speaker: segment.speakerId,
  }));
process.on("message", async (message) => {
  try {
    if (message.kind === "load" && message.role === "pyannote") {
      const sherpa = loadSherpaModule();
      pyannote = new sherpa.OfflineSpeakerDiarization({
        segmentation: { pyannote: { model: message.path }, numThreads: message.nThreads, debug: 0 },
        embedding: { model: message.embeddingPath, numThreads: message.nThreads, debug: 0 },
        clustering: { numClusters: -1, threshold: message.threshold },
        minDurationOn: 0.2,
        minDurationOff: 0.5,
      });
      if (pyannote.sampleRate !== 16000) throw new Error("Unsupported speaker model rate.");
      process.send({ type: "t3-speech-reply", ok: true, backend: "cpu" });
      return;
    }
    if (message.kind === "diarize-begin") {
      if (pyannote) {
        // Whole recording at once: the clustering needs every voice before it numbers them.
        pyannote.setConfig({
          clustering: {
            numClusters: message.speakers ?? -1,
            threshold: pyannote.config.clustering.threshold,
          },
        });
        heardChunks = [];
      } else {
        await diarizeStream?.reset();
        diarizer ??= model.createDiarizeSession(threads);
        diarizeStream = await diarizer.stream({ family: message.family });
      }
      process.send({ type: "t3-speech-reply", ok: true });
      return;
    }
    if (message.kind === "diarize-feed") {
      if (pyannote) heardChunks.push(message.pcm);
      else await diarizeStream.feed(message.pcm);
      process.send({ type: "t3-speech-reply", ok: true });
      return;
    }
    if (message.kind === "diarize-flush") {
      let turns;
      if (pyannote) {
        const samples = new Float32Array(
          heardChunks.reduce((size, chunk) => size + chunk.length, 0),
        );
        let at = 0;
        for (const chunk of heardChunks) {
          samples.set(chunk, at);
          at += chunk.length;
        }
        heardChunks = undefined;
        turns = samples.length ? pyannote.process(samples) : [];
      } else {
        turns = toTurns((await diarizeStream.flush()).segments);
        diarizeStream = undefined;
      }
      process.send({
        type: "t3-speech-reply",
        ok: true,
        turns: turns.map(({ start, end, speaker }) => ({ start, end, speaker })),
      });
      return;
    }
    // SCIENT-FORK:END
    if (message.kind === "load") {
      speech = await loadSpeechModule(message.moduleUrl);
      const { TranscribeModel, getAvailableBackends } = speech;
      const device = message.acceleration.startsWith("gpu:")
        ? getAvailableBackends().find(
            (item) =>
              (item.deviceType === "gpu" || item.deviceType === "igpu") &&
              JSON.stringify([item.kind, item.deviceId ?? item.name]) ===
                message.acceleration.slice(4),
          )
        : undefined;
      if (message.acceleration.startsWith("gpu:") && !device)
        throw new Error("The selected speech GPU is unavailable.");
      model = await TranscribeModel.load(
        message.path,
        device ? { device } : { backend: message.acceleration },
      );
      threads = { nThreads: message.nThreads };
      // SCIENT-FORK:START — a Silero-only process scores recording frames without ASR setup.
      if (message.role === "vad") {
        process.send({ type: "t3-speech-reply", ok: true, backend: model.backend });
        return;
      }
      if (message.role === "diarize") {
        process.send({
          type: "t3-speech-reply",
          ok: true,
          backend: model.backend,
          maxSpeakers: model.diarizeInfo.maxSpeakers,
        });
        return;
      }
      // SCIENT-FORK:END
      // A smaller window finalizes sooner but costs several times the compute, which only a
      // dedicated GPU absorbs; CPUs and integrated GPUs keep the model's own window.
      const buffered = { kind: "parakeet_buffered", chunkMs: 560, rightMs: 560 };
      lowLatency =
        model.device?.deviceType === "gpu" &&
        model.capabilities.supportsStreaming &&
        model.accepts?.(buffered)
          ? buffered
          : undefined;
      // Loading Silero with the model keeps the first recording from waiting on it.
      if (message.vadPath) await loadVad(message.vadPath).catch(disposeVad);
      process.send({
        type: "t3-speech-reply",
        ok: true,
        backend: model.backend,
        languages: model.capabilities.languages,
        supportsStreaming: model.capabilities.supportsStreaming,
        supportsLongForm: model.supports("long_form"),
        supportsTranslation: model.capabilities.supportsTranslate,
        // SCIENT-FORK:START — Scient reports language detection and prompt support.
        supportsLanguageDetection: model.capabilities.supportsLanguageDetect,
        // SCIENT-FORK:END
        supportsVocabulary: model.supports("vocabulary"),
        // SCIENT-FORK:START
        supportsInitialPrompt: model.supports("initial_prompt"),
        supportsContextPrompt: model.supports("context_prompt"),
        // SCIENT-FORK:END
      });
    } else if (message.kind === "begin") {
      await begin(message, true);
      process.send({ type: "t3-speech-reply", ok: true });
    } else if (message.kind === "feed") {
      const preview = await feed(message.pcm);
      process.send({ type: "t3-speech-reply", ok: true, revision: ++revision, preview });
    } else if (message.kind === "finish") {
      await feed(undefined, true);
      if (nativeStreaming && heardAudio) await stream.finalize();
      const text = nativeStreaming ? (heardAudio ? stream.text.full : "") : texts.join(" ").trim();
      resetAsr();
      audio = undefined;
      process.send({ type: "t3-speech-reply", ok: true, text });
    } else if (message.kind === "reset") {
      resetAsr();
      if (vad) await vad.streamReset();
      audio = undefined;
      process.send({ type: "t3-speech-reply", ok: true });
      // SCIENT-FORK:START — Silero frame scoring and hinted long-recording windows.
    } else if (message.kind === "score") {
      if (!vad) {
        if (model.vadInfo?.sampleRate !== 16000 || model.vadInfo.frameSamples !== 512)
          throw new Error("Unsupported Silero model frames.");
        vad = model.createVadSession({ nThreads: 1 });
      }
      const { probs } = await vad.streamFeed(message.pcm);
      process.send({ type: "t3-speech-reply", ok: true, probabilities: Array.from(probs) });
    } else if (message.kind === "window") {
      const options = message.options;
      const terms = message.hints.vocabulary ?? [];
      const promptText = message.hints.prompt?.trim();
      const supportsVocabulary = model.supports("vocabulary");
      const supportsContextPrompt = model.supports("context_prompt");
      const supportsInitialPrompt = model.supports("initial_prompt");
      if (supportsVocabulary && terms.length) options.vocabulary = terms;
      if (supportsContextPrompt || supportsInitialPrompt) {
        let prompt = "";
        const parts = [
          ...(supportsVocabulary ? [] : terms.map((value) => ({ value, separator: ", " }))),
          ...(promptText
            ? promptText.split(/\s+/u).map((value) => ({ value, separator: " " }))
            : []),
        ];
        for (const { value, separator } of parts) {
          const candidate = prompt ? prompt + separator + value : value;
          let length = Buffer.byteLength(candidate);
          try {
            if (typeof model.tokenize === "function") length = model.tokenize(candidate).length;
          } catch {}
          if (length <= 96) prompt = candidate;
          else if (separator === " ") break;
        }
        if (prompt && supportsContextPrompt) options.prompt = prompt;
        else if (prompt && supportsInitialPrompt)
          options.family = { kind: "whisper", initialPrompt: prompt };
      }
      if (model.supports("temperature_fallback")) {
        options.family = { kind: "whisper", conditionOnPrevTokens: false, ...options.family };
      }
      const result = await model.transcribe(message.pcm, options);
      process.send({ type: "t3-speech-reply", ok: true, result });
      // SCIENT-FORK:END
    } else if (message.kind === "transcribe") {
      let text;
      try {
        await begin(message, false);
        await feed(message.pcm, true);
        text = texts.join(" ").trim();
      } finally {
        // The offline session lives for this batch only; a loaded model can idle for minutes.
        resetAsr();
        audio = undefined;
      }
      process.send({ type: "t3-speech-reply", ok: true, text });
    }
  } catch (error) {
    process.send({
      type: "t3-speech-reply",
      ok: false,
      // SCIENT-FORK:START — the parent restores the native error class name.
      errorName: error?.constructor?.name,
      // SCIENT-FORK:END
      error: error instanceof Error ? (error.stack ?? error.message) : String(error),
    });
  }
});
// Exit teardown under in-flight native inference segfaults, so terminate without it.
process.on("disconnect", () => process.kill(process.pid, "SIGKILL"));
