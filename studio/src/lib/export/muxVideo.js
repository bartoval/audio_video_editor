// @ts-check

/** Bitrate of the exported mix, as the server export used */
const AUDIO_BITRATE = 256000;

/** Seconds of mix added at a time, kept just ahead of the video so the file stays interleaved */
const AUDIO_STEP = 1;

/**
 * The codec for the mix: AAC where the browser can encode it, Opus otherwise (Chrome on
 * Linux has no AAC encoder). Both play in MP4.
 * @param {typeof import('mediabunny')} mediabunny
 * @param {AudioBuffer} mix
 * @returns {Promise<'aac' | 'opus'>}
 */
const audioCodec = async ({ canEncodeAudio }, mix) => {
  const options = {
    numberOfChannels: mix.numberOfChannels,
    sampleRate: mix.sampleRate,
    bitrate: AUDIO_BITRATE
  };

  return (await canEncodeAudio('aac', options)) ? 'aac' : 'opus';
};

/**
 * Seconds of the mix as their own AudioBuffer
 * @param {AudioBuffer} mix
 * @param {number} from - seconds
 * @param {number} to - seconds
 */
const slice = (mix, from, to) => {
  const start = Math.round(from * mix.sampleRate);
  const end = Math.min(mix.length, Math.round(to * mix.sampleRate));
  const part = new AudioBuffer({
    length: end - start,
    numberOfChannels: mix.numberOfChannels,
    sampleRate: mix.sampleRate
  });

  for (let channel = 0; channel < mix.numberOfChannels; channel++) {
    part.copyToChannel(mix.getChannelData(channel).subarray(start, end), channel);
  }

  return part;
};

/**
 * Write an MP4 file with the video's picture, copied as it is, and the mix as its sound.
 * The video's own audio is dropped, as in the editor.
 * @param {Blob} video - MP4, MOV, MKV or WebM
 * @param {AudioBuffer} mix
 * @param {WritableStream} writable - receives the file, written at positions
 */
export async function muxVideo(video, mix, writable) {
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
  const format = new Mp4OutputFormat();
  /** @type {import('mediabunny').Output | null} */
  let output = null;

  try {
    const track = await input.getPrimaryVideoTrack();
    const codec = await track?.getCodec();

    if (!track || !codec) {
      throw new Error('The video has no picture this browser can read.');
    }

    if (!format.getSupportedCodecs().includes(codec)) {
      throw new Error(`An MP4 file cannot hold ${codec} video.`);
    }

    output = new Output({ format, target: new StreamTarget(writable, { chunked: true }) });

    const picture = new EncodedVideoPacketSource(codec);
    output.addVideoTrack(picture, { rotation: await track.getRotation() });

    const sound = new AudioBufferSource({
      codec: await audioCodec(mediabunny, mix),
      quality: new Quality({ bitrate: AUDIO_BITRATE })
    });
    output.addAudioTrack(sound);
    await output.start();

    const decoderConfig = await track.getDecoderConfig();
    let soundEnd = 0;
    const addSoundUntil = async time => {
      while (soundEnd < Math.min(time, mix.duration)) {
        const next = Math.min(soundEnd + AUDIO_STEP, mix.duration);
        await sound.add(slice(mix, soundEnd, next));
        soundEnd = next;
      }
    };

    let first = true;

    for await (const packet of new EncodedPacketSink(track).packets()) {
      await addSoundUntil(packet.timestamp + AUDIO_STEP);
      await picture.add(packet, first && decoderConfig ? { decoderConfig } : undefined);
      first = false;
    }

    await addSoundUntil(mix.duration);
    await output.finalize();
  } catch (error) {
    await output?.cancel().catch(() => {});
    throw error;
  } finally {
    input.dispose();
  }
}
