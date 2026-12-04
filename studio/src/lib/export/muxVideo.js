// @ts-check

/** Bitrate of the exported mix, as the server export used */
const AUDIO_BITRATE = 256000;

/** Seconds of mix kept ahead of the video, so the file stays interleaved */
const AUDIO_AHEAD = 1;

/**
 * The codec for the mix: AAC where the browser can encode it, Opus otherwise (Chrome on
 * Linux has no AAC encoder). Both play in MP4.
 * @param {typeof import('mediabunny')} mediabunny
 * @param {{ sampleRate: number, numberOfChannels: number }} format
 * @returns {Promise<'aac' | 'opus'>}
 */
const audioCodec = async ({ canEncodeAudio }, { sampleRate, numberOfChannels }) => {
  const options = { numberOfChannels, sampleRate, bitrate: AUDIO_BITRATE };

  return (await canEncodeAudio('aac', options)) ? 'aac' : 'opus';
};

/**
 * How long a video's picture lasts: its last frame's end, s. An export's sound lasts that long.
 * @param {Blob} video
 */
export async function videoDuration(video) {
  const { ALL_FORMATS, BlobSource, Input } = await import('mediabunny');
  const input = new Input({ source: new BlobSource(video), formats: ALL_FORMATS });

  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track) throw new Error('The video has no picture this browser can read.');
    return await track.computeDuration();
  } finally {
    input.dispose();
  }
}

/**
 * Write an MP4 file with the video's picture, copied as it is, and the mix as its sound, taken
 * piece by piece as the picture needs it: the whole mix is never in memory. The video's own
 * audio is dropped, as in the editor.
 * @param {Blob} video - MP4, MOV, MKV or WebM
 * @param {AsyncIterable<Float32Array[]>} pieces - the mix, each piece its channels
 * @param {{ sampleRate: number, numberOfChannels: number }} format
 * @param {WritableStream} writable - receives the file, written at positions
 */
export async function muxVideo(video, pieces, format, writable) {
  const mediabunny = await import('mediabunny');
  const {
    ALL_FORMATS,
    AudioBufferSource,
    BlobSource,
    EncodedPacketSink,
    EncodedVideoPacketSource,
    Input,
    Mp4OutputFormat,
    Output,
    Quality,
    StreamTarget
  } = mediabunny;

  const input = new Input({ source: new BlobSource(video), formats: ALL_FORMATS });
  const container = new Mp4OutputFormat();
  /** @type {import('mediabunny').Output | null} */
  let output = null;
  const mix = pieces[Symbol.asyncIterator]();

  try {
    const track = await input.getPrimaryVideoTrack();
    const codec = await track?.getCodec();

    if (!track || !codec) {
      throw new Error('The video has no picture this browser can read.');
    }

    if (!container.getSupportedCodecs().includes(codec)) {
      throw new Error(`An MP4 file cannot hold ${codec} video.`);
    }

    output = new Output({
      format: container,
      target: new StreamTarget(writable, { chunked: true })
    });

    const picture = new EncodedVideoPacketSource(codec);
    output.addVideoTrack(picture, { rotation: await track.getRotation() });

    const sound = new AudioBufferSource({
      codec: await audioCodec(mediabunny, format),
      quality: new Quality({ bitrate: AUDIO_BITRATE })
    });
    output.addAudioTrack(sound);
    await output.start();

    const decoderConfig = await track.getDecoderConfig();
    let soundEnd = 0;
    let soundDone = false;
    /** The mix's pieces, until `time` or its end */
    const addSoundUntil = async (/** @type {number} */ time) => {
      while (!soundDone && soundEnd < time) {
        const next = await mix.next();
        if (next.done) {
          soundDone = true;
          return;
        }
        const channels = next.value;
        const piece = new AudioBuffer({
          length: channels[0].length,
          numberOfChannels: format.numberOfChannels,
          sampleRate: format.sampleRate
        });
        channels.forEach((channel, index) => piece.copyToChannel(channel, index));
        await sound.add(piece);
        soundEnd += piece.duration;
      }
    };

    let first = true;

    for await (const packet of new EncodedPacketSink(track).packets()) {
      await addSoundUntil(packet.timestamp + AUDIO_AHEAD);
      await picture.add(packet, first && decoderConfig ? { decoderConfig } : undefined);
      first = false;
    }

    await addSoundUntil(Infinity);
    await output.finalize();
  } catch (error) {
    // The mix stops being made too
    await mix.return?.();
    await output?.cancel().catch(() => {});
    throw error;
  } finally {
    input.dispose();
  }
}
